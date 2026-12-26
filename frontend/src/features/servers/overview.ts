import type { Server, ServerStatus } from '@/store/servers'
import {
  CPU_WARN,
  DISK_WARN,
  MEMORY_WARN,
  cpuWarning,
  diskProblem,
  diskWarning,
  formatReadTime,
  memoryWarning,
} from './health'

type Row = { server: Server; status: ServerStatus | undefined }
export type Total = { used: number; free: number; total: number; percent: number }
export type Totals = {
  cpu: Total | null
  memory: Total | null
  disk: Total | null
  counted: number
  // Not connected, or connected without metrics to read.
  excluded: number
  checking: number
}

// Sums what the connected servers last reported. A server without a live
// reading counts towards nothing, and a metric it did not report only leaves
// that metric out.
export function resourceTotals(statuses: (ServerStatus | undefined)[]): Totals {
  const live = statuses.filter((s): s is ServerStatus => s?.state === 'online' && !s.problem)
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
    counted: live.length,
    excluded: statuses.length - live.length - checking,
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

export type Alert = {
  id: string
  server: Server
  severity: 'critical' | 'warning'
  message: string
  // The reason behind the message, when there is more to say.
  detail?: string
  action: 'connect' | 'details'
  actionLabel: string
}

// What needs attention right now, critical first. It comes from the same
// readings and limits as the status column, so a resolved one is gone with the
// next check. A server the user disconnected is no alert.
export function serverAlerts(rows: Row[], offlineSince: Record<string, string>): Alert[] {
  const alerts = rows.flatMap(({ server, status }) => alertsOf(server, status, offlineSince[server.id]))
  const rank = (a: Alert) => (a.severity === 'critical' ? 0 : 1)
  return alerts.sort((a, b) => rank(a) - rank(b) || a.server.name.localeCompare(b.server.name, undefined, { numeric: true }))
}

function alertsOf(server: Server, status: ServerStatus | undefined, since: string | undefined): Alert[] {
  if (!status || status.state === 'disconnected') return []
  const alert = (kind: string, over: Partial<Alert> & Pick<Alert, 'message'>): Alert => ({
    id: `${server.id}/${kind}`,
    server,
    severity: 'warning',
    action: 'details',
    actionLabel: 'View details',
    ...over,
  })
  switch (status.state) {
    case 'offline':
      return [
        alert('offline', {
          severity: 'critical',
          message: since
            ? `Not reachable since ${formatReadTime(since)}`
            : status.lastConnectedAt
              ? `Not reachable. Last connected ${formatReadTime(status.lastConnectedAt)}`
              : 'Not reachable',
          detail: status.problem,
          action: 'connect',
          actionLabel: 'Check connection',
        }),
      ]
    case 'auth':
      return [alert('auth', { message: `Reachable, not signed in. ${status.problem}`, actionLabel: 'Sign in' })]
    case 'hostkey':
      return [alert('hostkey', { message: status.problem, actionLabel: 'Review key' })]
    case 'hostkey-changed':
      return [alert('hostkey', { severity: 'critical', message: status.problem, actionLabel: 'Review key' })]
  }
  if (status.problem) {
    return [
      alert('metrics', {
        message: 'Connected, but the metrics could not be read',
        detail: status.problem,
        action: 'connect',
        actionLabel: 'Check connection',
      }),
    ]
  }
  const alerts = status.disks
    .filter((d) => d.problem || d.percent >= DISK_WARN)
    .map((d) =>
      alert(`disk${d.mount}`, d.problem ? { message: diskProblem(d) } : { message: diskWarning(d), actionLabel: 'Free up space' }),
    )
  if (status.memPercent >= MEMORY_WARN) alerts.push(alert('memory', { message: memoryWarning(status) }))
  if (status.cpuPercent >= CPU_WARN) alerts.push(alert('cpu', { message: cpuWarning(status) }))
  return alerts
}
