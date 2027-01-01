import type { Server, ServerStatus, ServerUpdates, UpdatesState } from '@/store/servers'

export const DISK_WARN = 85
export const MEMORY_WARN = 90
export const CPU_WARN = 95
export const DISK_CRITICAL = 95
export const MEMORY_CRITICAL = 95
// Times the number of cores, over five minutes.
export const LOAD_WARN = 2

export type HealthKind = 'checking' | 'online' | 'warning' | 'offline'
// The one set of status colors of the Servers workspace, the same as the cluster side's.
export const HEALTH_TEXT: Record<HealthKind, string> = {
  checking: 'text-muted-foreground',
  online: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  offline: 'text-destructive',
}
export const HEALTH_DOT: Record<HealthKind, string> = {
  checking: 'bg-muted-foreground/40 animate-pulse',
  online: 'bg-emerald-500',
  warning: 'bg-amber-500',
  offline: 'bg-destructive',
}

export type Health = { kind: HealthKind; label: string; detail: string }

// One verdict per server, used by the table, the filter chips, the detail
// header and the node panel, so they always agree.
export function serverHealth(status: ServerStatus | undefined): Health {
  if (!status) return { kind: 'checking', label: 'Checking…', detail: '' }
  switch (status.state) {
    case 'offline':
      return { kind: 'offline', label: 'Offline', detail: status.problem }
    case 'disconnected':
      return { kind: 'offline', label: 'Offline', detail: status.problem }
    case 'auth':
      return { kind: 'warning', label: 'Warning', detail: `Reachable, not signed in. ${status.problem}` }
    case 'hostkey':
      return { kind: 'warning', label: 'Confirm key', detail: status.problem }
    case 'hostkey-changed':
      return { kind: 'warning', label: 'Key changed', detail: status.problem }
  }
  if (status.problem) return { kind: 'warning', label: 'Warning', detail: status.problem }
  const reasons = status.disks.filter((d) => d.problem).map(diskProblem)
  const disk = fullestDisk(status)
  if (disk && disk.percent >= DISK_WARN) reasons.push(diskWarning(disk))
  if (status.memPercent >= MEMORY_WARN) reasons.push(memoryWarning(status))
  if (status.cpuPercent >= CPU_WARN) reasons.push(cpuWarning(status))
  if (loadHigh(status)) reasons.push(loadWarning(status))
  return reasons.length > 0
    ? { kind: 'warning', label: 'Warning', detail: reasons.join(' · ') }
    : { kind: 'online', label: 'Online', detail: '' }
}

export const diskWarning = (disk: ServerStatus['disks'][number]) =>
  `Disk ${disk.mount === '/' ? '' : `${disk.mount} `}is ${disk.percent}% full`
export const diskProblem = (disk: ServerStatus['disks'][number]) => `Disk ${disk.mount} cannot be read: ${disk.problem}`
export const memoryWarning = (status: ServerStatus) => `Memory is ${status.memPercent}% used`
export const cpuWarning = (status: ServerStatus) => `CPU is at ${status.cpuPercent}%`
export const loadHigh = (status: ServerStatus) => status.cpus > 0 && status.load5 >= LOAD_WARN * status.cpus
export const loadWarning = (status: ServerStatus) =>
  `Load is ${status.load5.toFixed(1)} over 5 minutes, on ${status.cpus} core${status.cpus === 1 ? '' : 's'}`

// The reading to show for a server: an old one while there is no newer.
export function shownReading(status: ServerStatus | undefined, lastGood: ServerStatus | undefined) {
  const live = status?.state === 'online' && !status.problem
  return live ? { reading: status, stale: false } : { reading: lastGood, stale: !!lastGood }
}

// The connection alone: a full disk does not make a signed-in server any less online.
export function connectionHealth(status: ServerStatus | undefined): Health {
  const health = serverHealth(status)
  return status?.state === 'online' ? { ...health, kind: 'online', label: 'Online' } : health
}

export function fullestDisk(status: ServerStatus | undefined) {
  return status?.disks.reduce<ServerStatus['disks'][number] | undefined>(
    (worst, disk) => (!worst || disk.percent > worst.percent ? disk : worst),
    undefined,
  )
}

export const isReachable = (status: ServerStatus | undefined) => status?.state === 'online'

// A server the user logged out of is signed in to again by opening a shell.
export const canOpenShell = (status: ServerStatus | undefined) => isReachable(status) || status?.state === 'disconnected'

export type StatusFilter = 'all' | 'online' | 'warning' | 'offline'

export function updateCount(updates: UpdatesState | undefined): number {
  return updates?.data?.packages.length ?? 0
}

// Whether a restart is due, or null where the system keeps no record of it.
export function rebootNeeded(updates: ServerUpdates): boolean | null {
  if (updates.rebootRequired) return true
  return updates.manager === 'apt' || updates.manager === 'windows' ? false : null
}

// How many of the updates fix security, or null where the system does not say.
export function securityCount(updates: ServerUpdates): number | null {
  if (updates.manager !== 'apt' && updates.manager !== 'windows') return null
  return updates.packages.filter((p) => p.security).length
}

export function matchesFilter(filter: StatusFilter, status: ServerStatus | undefined): boolean {
  return filter === 'all' || serverHealth(status).kind === filter
}

export function matchesQuery(server: Server, query: string, ...more: string[]): boolean {
  const q = query.trim().toLowerCase()
  return (
    q === '' ||
    [server.name, server.host, server.role, ...more, ...server.tags].some((v) => v.toLowerCase().includes(q))
  )
}

export function formatUptime(seconds: number): string {
  if (seconds <= 0) return '—'
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (seconds >= 86_400) return plural(Math.floor(seconds / 86_400), 'day')
  if (seconds >= 3_600) return plural(Math.floor(seconds / 3_600), 'hour')
  return plural(Math.max(1, Math.floor(seconds / 60)), 'minute')
}

// The date matters only once a reading is not from today.
export function formatReadTime(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'not yet'
  const at = new Date(iso)
  const time = at.toLocaleTimeString()
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString()}, ${time}`
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${i > 0 && value < 10 ? value.toFixed(1) : Math.round(value)} ${units[i]}`
}

// What a list shows, worded like the resource lists: "2 of 5 services across all groups".
export function listCount(shown: number, total: number, unit: string, allGroups = false): string {
  const units = `${total} ${unit}${total === 1 ? '' : 's'}`
  return (shown === total ? units : `${shown} of ${units}`) + (allGroups ? ' across all groups' : '')
}

export function serverForNode(servers: Server[], node: string, ip: string): Server | undefined {
  return servers.find((s) => s.host === ip || s.host === node)
}
