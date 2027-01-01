import type { Server, ServerStatus, UpdatesState } from '@/store/servers'
import {
  CPU_WARN,
  DISK_CRITICAL,
  DISK_WARN,
  MEMORY_CRITICAL,
  MEMORY_WARN,
  cpuWarning,
  diskProblem,
  diskWarning,
  formatBytes,
  formatReadTime,
  loadHigh,
  loadWarning,
  memoryWarning,
  updateCount,
} from './health'

type Row = { server: Server; status: ServerStatus | undefined }
export type Total = { used: number; free: number; total: number; percent: number }
export type Totals = {
  cpu: Total | null
  memory: Total | null
  disk: Total | null
  counted: number
  // Entries whose machine another entry already counts for.
  repeated: number
  // Not connected, or connected without metrics to read.
  excluded: number
  checking: number
}

// Sums what the connected servers last reported. A server without a live
// reading counts towards nothing, and a metric it did not report only leaves
// that metric out.
export function resourceTotals(statuses: (ServerStatus | undefined)[]): Totals {
  const read = statuses.filter((s): s is ServerStatus => s?.state === 'online' && !s.problem)
  // A machine that is in the list twice is still one machine.
  const live = read.filter((s, i) => !s.machineId || read.findIndex((o) => o.machineId === s.machineId) === i)
  const cpu = live.filter((s) => s.cpus > 0 && s.cpuPercent >= 0)
  const memory = live.filter((s) => s.memTotalBytes > 0)
  // Network storage is left out: several servers may have the same mounted.
  const disks = live.flatMap((s) => ownDisks(s.disks))
  const sum = <T>(list: T[], value: (item: T) => number) => list.reduce((n, item) => n + value(item), 0)

  const cores = sum(cpu, (s) => s.cpus)
  const usedCores = sum(cpu, (s) => (s.cpus * s.cpuPercent) / 100)
  const memTotal = sum(memory, (s) => s.memTotalBytes)
  const memUsed = sum(memory, (s) => s.memUsedBytes)
  const diskUsed = sum(disks, (d) => d.usedBytes)
  const diskFree = sum(disks, (d) => d.availBytes)
  const checking = statuses.filter((s) => !s).length
  return {
    cpu: total(usedCores, cores - usedCores, cores),
    memory: total(memUsed, memTotal - memUsed, memTotal),
    // Used and free do not add up to the total: a filesystem keeps some for
    // root. The percentage leaves that out, as df does.
    disk: total(diskUsed, diskFree, sum(disks, (d) => d.totalBytes)),
    counted: read.length,
    repeated: read.length - live.length,
    excluded: statuses.length - read.length - checking,
    checking,
  }
}

type Disk = ServerStatus['disks'][number]

// The datasets of a ZFS pool all report the free space they share, so a pool
// counts it once.
function ownDisks(disks: Disk[]): Pick<Disk, 'usedBytes' | 'availBytes' | 'totalBytes'>[] {
  const own = disks.filter((d) => !d.network && !d.problem)
  const pools = new Map<string, { usedBytes: number; availBytes: number; totalBytes: number }>()
  for (const d of own.filter((d) => d.fsType === 'zfs')) {
    const name = d.device.split('/')[0]
    const pool = pools.get(name) ?? { usedBytes: 0, availBytes: 0, totalBytes: 0 }
    pool.usedBytes += d.usedBytes
    pool.availBytes = Math.max(pool.availBytes, d.availBytes)
    pool.totalBytes = pool.usedBytes + pool.availBytes
    pools.set(name, pool)
  }
  return [...own.filter((d) => d.fsType !== 'zfs'), ...pools.values()]
}

function total(used: number, free: number, all: number): Total | null {
  return all > 0 ? { used, free, total: all, percent: Math.round((used / (used + free || 1)) * 100) } : null
}

// Fractions matter on a server with a core or two.
export const formatCores = (n: number) => String(n < 1 ? Math.round(n * 100) / 100 : Math.round(n * 10) / 10)

// One server with the most of a resource in use.
export type Busiest = { server: Server; percent: number }

export function busiest(rows: Row[], resource: 'cpu' | 'memory' | 'disk'): Busiest | null {
  return rows.reduce<Busiest | null>((most, { server, status }) => {
    const percent = resourceTotals([status])[resource]?.percent
    return percent !== undefined && (!most || percent > most.percent) ? { server, percent } : most
  }, null)
}

// The entries of the list that lead to the same machine, each set once. Two
// addresses may be one machine, and one address with two ports two of them.
export function sameMachines(rows: Row[]): Row[][] {
  const sets = new Map<string, Row[]>()
  for (const row of rows) {
    const key = row.status?.machineId || `host ${row.server.host.toLowerCase()}`
    sets.set(key, [...(sets.get(key) ?? []), row])
  }
  // A server whose machine is not known goes by its address.
  for (const [key, set] of [...sets]) {
    if (!key.startsWith('host ')) continue
    const known = [...sets.entries()].find(([k, s]) => !k.startsWith('host ') && s.some((r) => `host ${r.server.host.toLowerCase()}` === key))
    if (!known) continue
    sets.set(known[0], [...known[1], ...set])
    sets.delete(key)
  }
  return [...sets.values()].filter((set) => set.length > 1)
}

export type Alert = {
  id: string
  severity: 'critical' | 'warning' | 'info'
  title: string
  message: string
  // The reason behind the message, when there is more to say.
  detail?: string
  // The one it is about, or all of them.
  servers: Server[]
  action: 'connect' | 'details' | 'compare' | 'updates'
  actionLabel: string
}

type Context = {
  offlineSince: Record<string, string>
  // Checks in a row that gave no reading, and when the last one did.
  failures: Record<string, number>
  lastRead: Record<string, string>
  updates: Record<string, UpdatesState>
}

const RANK = { critical: 0, warning: 1, info: 2 }

// What needs attention right now, critical first. It comes from the same
// readings and limits as the status of a server, so a resolved one is gone with
// the next check. A server the user disconnected is no alert.
export function serverAlerts(rows: Row[], context: Context): Alert[] {
  const alerts = [...rows.flatMap((row) => alertsOf(row, context)), ...sharedAlerts(rows, context.updates)]
  const name = (a: Alert) => a.servers[0].name
  return alerts.sort((a, b) => RANK[a.severity] - RANK[b.severity] || name(a).localeCompare(name(b), undefined, { numeric: true }))
}

// What concerns several servers is one alert, not one for each.
function sharedAlerts(rows: Row[], updates: Context['updates']): Alert[] {
  const alerts: Alert[] = sameMachines(rows).map((set) => {
    const servers = set.map((r) => r.server)
    const hosts = [...new Set(servers.map((s) => s.host))]
    return {
      id: `same/${servers.map((s) => s.id).join('+')}`,
      severity: 'info',
      title: hosts.length === 1 ? 'Duplicate Server Address' : 'Same Machine Twice',
      message: `${listed(servers.map((s) => s.name))} ${hosts.length === 1 ? 'use' : 'are one machine at'} ${listed(hosts)}`,
      servers,
      action: 'compare',
      actionLabel: 'Compare',
    }
  })
  const waiting = rows.filter((r) => updateCount(updates[r.server.id]) > 0)
  if (waiting.length > 0) {
    const packages = waiting.flatMap((r) => updates[r.server.id].data?.packages ?? [])
    const security = packages.filter((p) => p.security).length
    const one = packages.length === 1
    alerts.push({
      id: 'updates',
      severity: 'info',
      title: 'Pending Updates',
      message:
        `${packages.length} update${one ? ' is' : 's are'} waiting across ${waiting.length} server${waiting.length === 1 ? '' : 's'}` +
        (security > 0 ? `, ${security} for security` : ''),
      servers: waiting.map((r) => r.server),
      action: 'updates',
      actionLabel: 'Review Updates',
    })
  }
  return alerts
}

const listed = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

function alertsOf({ server, status }: Row, { offlineSince, failures, lastRead }: Context): Alert[] {
  if (!status || status.state === 'disconnected') return []
  const alert = (kind: string, over: Partial<Alert> & Pick<Alert, 'title' | 'message'>): Alert => ({
    id: `${server.id}/${kind}`,
    servers: [server],
    severity: 'warning',
    action: 'details',
    actionLabel: 'Details',
    ...over,
  })
  const since = offlineSince[server.id]
  const tries = failures[server.id] ?? 0
  const read = lastRead[server.id]
  const stale = read ? `. Its figures are from ${formatReadTime(read)}` : ''
  switch (status.state) {
    case 'offline':
      return [
        alert('offline', {
          severity: 'critical',
          title: 'Server Unreachable',
          message:
            (since
              ? `Not reachable since ${formatReadTime(since)}`
              : status.lastConnectedAt
                ? `Not reachable. Last connected ${formatReadTime(status.lastConnectedAt)}`
                : 'Not reachable') + (tries > 2 ? `, ${tries} checks failed in a row` : ''),
          detail: status.problem + stale,
          action: 'connect',
          actionLabel: 'Check connection',
        }),
      ]
    case 'auth':
      return [alert('auth', { title: 'Sign-in Failed', message: `Reachable, not signed in. ${status.problem}`, actionLabel: 'Sign in' })]
    case 'hostkey':
      return [alert('hostkey', { title: 'Host Key Not Confirmed', message: status.problem, actionLabel: 'Review key' })]
    case 'hostkey-changed':
      return [alert('hostkey', { severity: 'critical', title: 'Host Key Changed', message: status.problem, actionLabel: 'Review key' })]
  }
  if (status.problem) {
    return [
      alert('metrics', {
        title: 'Monitoring Data Is Stale',
        message: `Connected, but the metrics could not be read${stale}`,
        detail: status.problem,
        action: 'connect',
        actionLabel: 'Check connection',
      }),
    ]
  }
  const alerts = status.disks
    .filter((d) => d.problem || d.percent >= DISK_WARN)
    .map((d) =>
      d.problem
        ? alert(`disk${d.mount}`, { title: 'Disk Cannot Be Read', message: diskProblem(d) })
        : alert(`disk${d.mount}`, {
            severity: d.percent >= DISK_CRITICAL ? 'critical' : 'warning',
            title: 'High Disk Usage',
            message: `${diskWarning(d)}, ${formatBytes(d.availBytes)} available`,
          }),
    )
  if (status.memPercent >= MEMORY_WARN) {
    alerts.push(
      alert('memory', {
        severity: status.memPercent >= MEMORY_CRITICAL ? 'critical' : 'warning',
        title: 'High RAM Usage',
        message: `${memoryWarning(status)}, ${formatBytes(status.memTotalBytes - status.memUsedBytes)} available`,
      }),
    )
  }
  if (status.cpuPercent >= CPU_WARN) alerts.push(alert('cpu', { title: 'High CPU Usage', message: cpuWarning(status) }))
  if (loadHigh(status)) alerts.push(alert('load', { title: 'High Load Average', message: loadWarning(status) }))
  return alerts
}
