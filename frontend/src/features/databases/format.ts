import { formatBytes, formatUptime } from '@/features/servers/health'
import { readUri } from './mongoUri'
import type { Alert, Cluster, Instance, Status } from './api'

export const ENGINES = [
  { id: 'postgresql', label: 'PostgreSQL', port: 5432 },
  { id: 'mysql', label: 'MySQL', port: 3306 },
  { id: 'mariadb', label: 'MariaDB', port: 3306 },
  { id: 'clickhouse', label: 'ClickHouse', port: 8123 },
  { id: 'redis', label: 'Redis', port: 6379 },
  { id: 'mongodb', label: 'MongoDB', port: 27017 },
]
export const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine

// A mongodb+srv address has no port, and a URI can name several hosts.
export const addressOf = (i: Instance) => (i.uri ? (readUri(i.uri)?.hosts.join(', ') ?? i.host) : i.host.includes(':') ? `[${i.host}]:${i.port}` : `${i.host}:${i.port}`)

export type Unit = 'percent' | 'bytes' | 'bps' | 'ms' | 'seconds' | 'number' | 'rate' | 'uptime' | 'times'

export const METRICS: Record<string, { label: string; unit: Unit }> = {
  cpu_pct: { label: 'CPU', unit: 'percent' },
  mem_pct: { label: 'RAM', unit: 'percent' },
  mem_used_bytes: { label: 'RAM used', unit: 'bytes' },
  mem_total_bytes: { label: 'RAM total', unit: 'bytes' },
  disk_pct: { label: 'Disk consumption', unit: 'percent' },
  disk_free_bytes: { label: 'Disk free', unit: 'bytes' },
  disk_read_bps: { label: 'Disk read', unit: 'bps' },
  disk_write_bps: { label: 'Disk write', unit: 'bps' },
  disk_read_iops: { label: 'Read IOPS', unit: 'rate' },
  disk_write_iops: { label: 'Write IOPS', unit: 'rate' },
  disk_busy_pct: { label: 'Disk busy', unit: 'percent' },
  disk_latency_ms: { label: 'Disk latency', unit: 'ms' },
  disk_io_baseline: { label: 'Disk I/O against its baseline', unit: 'times' },
  net_rx_bps: { label: 'Network received', unit: 'bps' },
  net_tx_bps: { label: 'Network sent', unit: 'bps' },
  db_rx_bps: { label: 'Received by the database', unit: 'bps' },
  db_tx_bps: { label: 'Sent by the database', unit: 'bps' },
  uptime_s: { label: 'Uptime', unit: 'uptime' },
  host_uptime_s: { label: 'Machine uptime', unit: 'uptime' },
  response_ms: { label: 'Time to read the metrics', unit: 'ms' },
  connections: { label: 'Connections', unit: 'number' },
  connections_max: { label: 'Max connections', unit: 'number' },
  connections_pct: { label: 'Connections used', unit: 'percent' },
  connections_active: { label: 'Active connections', unit: 'number' },
  connections_idle: { label: 'Idle connections', unit: 'number' },
  connections_idle_tx: { label: 'Idle in a transaction', unit: 'number' },
  connections_ps: { label: 'New connections', unit: 'rate' },
  blocked: { label: 'Waiting for a lock', unit: 'number' },
  deadlocks: { label: 'Deadlocks in 5 minutes', unit: 'number' },
  lock_wait_ms: { label: 'Average lock wait', unit: 'ms' },
  qps: { label: 'Queries', unit: 'rate' },
  tps: { label: 'Transactions', unit: 'rate' },
  latency_ms: { label: 'Query latency', unit: 'ms' },
  errors_ps: { label: 'Query errors', unit: 'rate' },
  slow_queries: { label: 'Slow queries', unit: 'number' },
  longest_query_s: { label: 'Longest running query', unit: 'seconds' },
  longest_tx_s: { label: 'Longest transaction', unit: 'seconds' },
  cache_hit_pct: { label: 'Cache hit ratio', unit: 'percent' },
  reads_ps: { label: 'Finds', unit: 'rate' },
  inserts_ps: { label: 'Inserts', unit: 'rate' },
  updates_ps: { label: 'Updates', unit: 'rate' },
  deletes_ps: { label: 'Deletes', unit: 'rate' },
  cache_used_bytes: { label: 'Cache used', unit: 'bytes' },
  cache_max_bytes: { label: 'Cache size', unit: 'bytes' },
  rows_read_ps: { label: 'Rows read', unit: 'rate' },
  rows_written_ps: { label: 'Rows written', unit: 'rate' },
  size_bytes: { label: 'Database size', unit: 'bytes' },
  wal_bytes: { label: 'WAL, binary log or oplog', unit: 'bytes' },
  wal_bps: { label: 'WAL written', unit: 'bps' },
  temp_bytes: { label: 'Temporary files', unit: 'bytes' },
  databases: { label: 'Databases', unit: 'number' },
  engine_mem_bytes: { label: 'Memory of the database', unit: 'bytes' },
  memory_limit_pct: { label: 'Memory limit used', unit: 'percent' },
  fragmentation: { label: 'Memory fragmentation', unit: 'times' },
  keys: { label: 'Keys', unit: 'number' },
  evicted_keys: { label: 'Evicted keys', unit: 'number' },
  rdb_age_s: { label: 'Age of the last snapshot', unit: 'uptime' },
  replication_lag_s: { label: 'Replication lag', unit: 'seconds' },
  replication_lag_bytes: { label: 'Replication lag in WAL', unit: 'bytes' },
  replication_broken: { label: 'Replication broken', unit: 'number' },
  replication_queue: { label: 'Replication queue', unit: 'number' },
  inactive_slots: { label: 'Unused replication slots', unit: 'number' },
  nodes_down: { label: 'Nodes down', unit: 'number' },
  galera_nodes: { label: 'Galera nodes', unit: 'number' },
  galera_flow_control: { label: 'Paused by flow control', unit: 'percent' },
  cluster_slots: { label: 'Slots served', unit: 'number' },
  parts: { label: 'Parts', unit: 'number' },
  parts_per_partition: { label: 'Most parts in a partition', unit: 'number' },
  merges: { label: 'Merges running', unit: 'number' },
  mutations_running: { label: 'Mutations running', unit: 'number' },
  mutations_pending: { label: 'Mutations not done', unit: 'number' },
  mutations_failed: { label: 'Mutations failing', unit: 'number' },
  offline: { label: 'Offline', unit: 'number' },
  connection_lost: { label: 'Connection lost', unit: 'number' },
  backup_failed: { label: 'Backup failed', unit: 'number' },
}

export const metricLabel = (metric: string) => METRICS[metric]?.label ?? metric

const plain = (v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) >= 100 || Number.isInteger(v) ? 0 : Math.abs(v) >= 1 ? 1 : 2 })

export function formatUnit(value: number, unit: Unit): string {
  switch (unit) {
    case 'percent':
      return `${plain(value)}%`
    case 'bytes':
      return formatBytes(value)
    case 'bps':
      return `${formatBytes(value)}/s`
    case 'rate':
      return `${plain(value)}/s`
    case 'ms':
      return value >= 10_000 ? `${plain(value / 1000)} s` : `${plain(value)} ms`
    case 'seconds':
      if (value >= 3600) return `${plain(value / 3600)} h`
      return value >= 120 ? `${plain(value / 60)} min` : `${plain(value)} s`
    case 'uptime':
      return value > 0 ? formatUptime(value) : '—'
    case 'times':
      return `${plain(value)}×`
    default:
      return plain(value)
  }
}

export const formatMetric = (metric: string, value: number) => formatUnit(value, METRICS[metric]?.unit ?? 'number')

// What was not measured is not zero.
export const metricText = (status: Status | undefined, metric: string) => {
  const v = status?.metrics?.[metric]
  return v === undefined ? 'N/A' : formatMetric(metric, v)
}

export function formatTime(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString()
}

export type HealthTone = 'good' | 'warning' | 'bad' | 'none'
export function healthMeta(health: string): { label: string; tone: HealthTone } {
  switch (health) {
    case 'healthy':
      return { label: 'Healthy', tone: 'good' }
    case 'warning':
      return { label: 'Warning', tone: 'warning' }
    case 'critical':
      return { label: 'Critical', tone: 'bad' }
    case 'offline':
      return { label: 'Offline', tone: 'bad' }
    default:
      return { label: 'Unknown', tone: 'none' }
  }
}

export function stateMeta(status: Status | undefined): { label: string; tone: HealthTone } {
  switch (status?.state) {
    case 'online':
      return { label: 'Connected', tone: 'good' }
    case 'offline':
      return { label: 'Offline', tone: 'bad' }
    case 'auth':
      return { label: status.needsSecret ? 'Password needed' : 'Sign-in refused', tone: 'warning' }
    case 'error':
      return { label: 'Error', tone: 'warning' }
    case 'unreachable':
      return { label: 'Not reachable', tone: 'warning' }
    case 'paused':
      return { label: 'Disconnected', tone: 'none' }
    default:
      return { label: 'Connecting…', tone: 'none' }
  }
}

export const TONE_TEXT: Record<HealthTone, string> = {
  good: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  bad: 'text-destructive',
  none: 'text-muted-foreground',
}
export const TONE_DOT: Record<HealthTone, string> = {
  good: 'bg-emerald-500',
  warning: 'bg-amber-500',
  bad: 'bg-destructive',
  none: 'bg-muted-foreground/40',
}

export const roleLabel = (role: string) => (role ? role[0].toUpperCase() + role.slice(1) : 'N/A')

export const isEvent = (metric: string) =>
  ['offline', 'connection_lost', 'replication_broken', 'backup_failed'].includes(metric)

export function alertMessage(a: Alert): string {
  const what = a.subject ? `${a.name} on ${a.subject}` : a.name
  if (isEvent(a.metric)) return a.problem ? `${what}: ${a.problem}` : what
  return `${what}: ${formatMetric(a.metric, a.value)}, limit ${formatMetric(a.metric, a.threshold)}`
}

// Averages only what was measured, or null when nothing was.
export function average(statuses: (Status | undefined)[], metric: string): number | null {
  const values = statuses.map((s) => s?.metrics?.[metric]).filter((v): v is number => v !== undefined)
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
}
export function total(statuses: (Status | undefined)[], ...metrics: string[]): number | null {
  const values = statuses.flatMap((s) => metrics.map((m) => s?.metrics?.[m])).filter((v): v is number => v !== undefined)
  return values.length ? values.reduce((a, b) => a + b, 0) : null
}

export function toCSV(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    let s = v === null ? '' : String(v)
    // A spreadsheet would run a text that starts like a formula.
    if (typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = `'${s}`
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n'
}

export function matches(i: Instance, status: Status | undefined, query: string): boolean {
  const q = query.trim().toLowerCase()
  return (
    !q ||
    [i.name, addressOf(i), engineLabel(i.engine), i.environment, i.cluster, status?.version ?? '', healthMeta(status?.health ?? '').label, ...i.tags].some((v) =>
      v.toLowerCase().includes(q),
    )
  )
}

const HOST_METRICS = /^(cpu_|mem_|disk_|net_)/

export function whyMissing(status: Status | undefined, metric: string): string {
  if (!status) return ''
  if (status.notes?.[metric]) return status.notes[metric]!
  if (HOST_METRICS.test(metric)) return status.hostProblem || 'Choose where the figures of the machine come from in the settings of this database.'
  return status.state === 'online' ? '' : status.problem
}

// The charts every database has.
export const CHARTS = [
  'cpu_pct', 'mem_pct', 'disk_pct', 'disk_read_bps', 'disk_write_bps', 'net_rx_bps', 'net_tx_bps', 'latency_ms', 'qps', 'connections', 'cache_hit_pct', 'replication_lag_s',
]

export function roles(c: Cluster): string {
  const n = (role: string) => c.nodes.filter((x) => x.role === role).length
  const parts = [
    n('primary') && `${n('primary')} primary`,
    n('replica') && `${n('replica')} replica${n('replica') === 1 ? '' : 's'}`,
    n('sentinel') && `${n('sentinel')} sentinel${n('sentinel') === 1 ? '' : 's'}`,
    n('router') && `${n('router')} router${n('router') === 1 ? '' : 's'}`,
    n('arbiter') && `${n('arbiter')} arbiter${n('arbiter') === 1 ? '' : 's'}`,
    n('node') && `${n('node')} equal node${n('node') === 1 ? '' : 's'}`,
  ].filter(Boolean)
  return parts.join(', ') || 'N/A'
}

// Databases whose figures come from the same machine would count it twice.
export function onePerMachine(instances: Instance[]): Instance[] {
  const key = (i: Instance) => {
    switch (i.hostSource) {
      case 'local':
        return 'local'
      case 'server':
        return `server ${i.serverId}`
      case 'prometheus':
        return `prometheus ${i.prometheusUrl} ${i.prometheusInstance}`
      default:
        return i.id
    }
  }
  const seen = new Set<string>()
  return instances.filter((i) => !i.paused && !seen.has(key(i)) && seen.add(key(i)))
}
