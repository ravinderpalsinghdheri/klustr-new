import type { AuditRow } from '@/lib/api.generated'
import { HEALTH_TEXT } from '../health'

export const TYPE_LABEL: Record<string, string> = {
  shared: 'Shared connection',
  terminal: 'Terminal',
  'dedicated-shell': 'Dedicated Shell',
}

export const STATUS_LABEL: Record<string, string> = {
  connecting: 'Connecting',
  connected: 'Connected',
  disconnected: 'Disconnected',
  failed: 'Failed',
  interrupted: 'Interrupted',
}

export const STATUS_TEXT: Record<string, string> = {
  connecting: HEALTH_TEXT.checking,
  connected: HEALTH_TEXT.online,
  disconnected: 'text-muted-foreground',
  failed: HEALTH_TEXT.offline,
  interrupted: HEALTH_TEXT.warning,
}

export const ENV_LABEL: Record<string, string> = {
  production: 'Production',
  staging: 'Staging',
  development: 'Development',
  testing: 'Testing',
  unclassified: 'Unclassified',
}

export const INITIATED_LABEL: Record<string, string> = {
  user: 'The user',
  'background-check': 'A background status check',
  'auto-reconnect': 'An automatic reconnect',
}

export const EVENT_LABEL: Record<string, string> = {
  initiated: 'Connection initiated',
  connected: 'Connected',
  'auth-failed': 'Authentication failed',
  'connect-failed': 'Connection failed',
  'timed-out': 'Connection timed out',
  lost: 'Connection lost',
  reconnecting: 'Reconnecting',
  reconnected: 'Reconnected',
  'terminal-opened': 'Terminal opened',
  'terminal-closed': 'Terminal closed',
  disconnected: 'Disconnected',
  interrupted: 'Interrupted',
  'bookmark-added': 'Bookmark added',
  'bookmark-removed': 'Bookmark removed',
  'comment-added': 'Comment added',
  'comment-edited': 'Comment edited',
  'comment-deleted': 'Comment deleted',
  'reference-added': 'Reference added',
  'reference-removed': 'Reference removed',
}

export const CATEGORY_LABEL: Record<string, string> = {
  deployment: 'Deployment',
  maintenance: 'Maintenance',
  troubleshooting: 'Troubleshooting',
  configuration: 'Configuration update',
  emergency: 'Emergency access',
  restart: 'Application restart',
  incident: 'Incident investigation',
  monitoring: 'Routine monitoring',
  other: 'Other',
}

export const REF_TYPE_LABEL: Record<string, string> = {
  deployment: 'Deployment',
  incident: 'Incident',
  change: 'Change Request',
  maintenance: 'Maintenance Ticket',
  task: 'Task',
}

export const ADMIN_ACTION_LABEL: Record<string, string> = {
  export: 'Export',
  'retention-policy': 'Retention policy changed',
  'retention-delete': 'Sessions deleted',
}

// Mirrors the backend's check, to say so before saving.
export const REF_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}$/
export const MAX_COMMENT = 2000
export const MAX_DESCRIPTION = 200

// Successful, failed and informational events, in the workspace's colors.
export const EVENT_TEXT: Record<string, string> = {
  connected: HEALTH_TEXT.online,
  reconnected: HEALTH_TEXT.online,
  'auth-failed': HEALTH_TEXT.offline,
  'connect-failed': HEALTH_TEXT.offline,
  'timed-out': HEALTH_TEXT.offline,
  lost: HEALTH_TEXT.warning,
  reconnecting: HEALTH_TEXT.warning,
  interrupted: HEALTH_TEXT.warning,
}

export const label = (map: Record<string, string>, key: string) => map[key] ?? key

// formatDuration renders whole seconds as 1h 02m 05s; -1 is unknown.
export function formatDuration(seconds: number): string {
  if (seconds < 0) return 'Unknown'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`
  if (m > 0) return `${m}m ${pad(s)}s`
  return `${s}s`
}

// liveSeconds counts an open session up to now; the backend's figure is from
// the moment of the query.
export function liveSeconds(row: AuditRow, now: number): number {
  if (row.status !== 'connected' || !row.connectedAt) return row.seconds
  return Math.max(0, Math.floor((now - new Date(row.connectedAt).getTime()) / 1000))
}

// The history is kept in UTC; it is shown in the time zone the user picks,
// the computer's own unless they pick another. '' is the computer's.
export const TIME_ZONE_KEY = 'klustr.logs.timeZone'
const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone })
    return true
  } catch {
    return false
  }
}
const readZone = () => {
  try {
    const zone = localStorage.getItem(TIME_ZONE_KEY) ?? ''
    return zone && validZone(zone) ? zone : ''
  } catch {
    return ''
  }
}
let zone = readZone()
export const timeZone = () => zone
export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local'
export function setTimeZone(next: string) {
  zone = next && validZone(next) ? next : ''
  try {
    if (zone) localStorage.setItem(TIME_ZONE_KEY, zone)
    else localStorage.removeItem(TIME_ZONE_KEY)
  } catch {
    // Not kept, but still used.
  }
}
export function timeZoneOptions(): { id: string; label: string }[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return [
    { id: '', label: `This computer (${localTimeZone()})` },
    { id: 'UTC', label: 'UTC' },
    ...all.filter((z) => z !== 'UTC').map((z) => ({ id: z, label: z })),
  ]
}
const zoned = () => (zone ? { timeZone: zone } : {})

export const formatDate = (iso: string) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', ...zoned() }) : '—'

export const formatTime = (iso: string) =>
  iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', ...zoned() }) : ''

// zoneOffset is how far the zone's wall clock is ahead of UTC at a moment.
function zoneOffset(ms: number, z: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  )
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  return wall - Math.floor(ms / 1000) * 1000
}

// midnight is the start of a calendar day in the chosen zone.
export function midnight(y: number, m: number, d: number, z = zone): number {
  if (!z) return new Date(y, m - 1, d).getTime()
  const guess = Date.UTC(y, m - 1, d)
  const first = guess - zoneOffset(guess, z)
  return guess - zoneOffset(first, z)
}

export const formatDateTime = (iso: string) => (iso ? `${formatDate(iso)}, ${formatTime(iso)}` : '—')

// timeSpan is the start and end of a session; only what was seen is shown.
export function timeSpan(row: AuditRow): string {
  const start = formatTime(row.startedAt)
  if (row.endedAt) return `${start} – ${formatTime(row.endedAt)}`
  if (row.status === 'connected' || row.status === 'connecting') return `${start} – now`
  if (row.status === 'interrupted') return `${start} – not recorded`
  return start
}

export type Range = '24h' | '7d' | '30d' | '90d' | 'all' | 'custom'

export const RANGES: { id: Range; label: string }[] = [
  { id: '24h', label: 'Last 24 hours' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom range' },
]

const DAY = 86_400_000

// rangeBounds turns a range into the From and To of the filter. Custom dates
// are whole local days, To included.
// A custom range is read in the chosen time zone.
export function rangeBounds(range: Range, fromDate: string, toDate: string, now = Date.now(), z = zone): { from: string; to: string } {
  const days = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 } as const
  if (range === 'all') return { from: '', to: '' }
  if (range !== 'custom') return { from: new Date(now - days[range] * DAY).toISOString().replace(/\.\d{3}Z$/, 'Z'), to: '' }
  const local = (date: string, addDays: number) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return ''
    const [y, m, d] = date.split('-').map(Number)
    return new Date(midnight(y, m, d + addDays, z)).toISOString().replace(/\.\d{3}Z$/, 'Z')
  }
  return { from: local(fromDate, 0), to: local(toDate, 1) }
}
