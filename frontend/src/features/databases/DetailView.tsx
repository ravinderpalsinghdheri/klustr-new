import { useMemo, useState } from 'react'
import { ArrowLeft, Pencil, RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatReadTime } from '@/features/servers/health'
import { isOpen, useDatabasesStore, type DetailTab } from '@/store/databases'
import { attempt } from './actions'
import { AlertRow } from './AlertRow'
import { Charts } from './AnalyticsView'
import { dbApi, type Instance, type Status } from './api'
import { BackupPanel } from './BackupsView'
import { ClusterDetail } from './ClustersView'
import { DatabaseDialog } from './DatabaseDialog'
import { PasswordForm } from './PasswordForm'
import { addressOf, CHARTS, engineLabel, metricLabel, roleLabel } from './format'
import { LogPanel } from './LogPanel'
import { readUri, URI_KIND } from './mongoUri'
import { HealthLabel, MetricValue, Page, Panel, Problem, StateLabel, Tile } from './parts'
import { QueryTiles } from './QueriesView'
import { RangePicker } from './RangePicker'
import { SectionTables } from './SectionTables'
import { FilesystemPanel } from './StorageView'
import type { Range } from './useHistory'

const TABS: { id: DetailTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'queries', label: 'Queries' },
  { id: 'connections', label: 'Connections' },
  { id: 'replication', label: 'Replication' },
  { id: 'storage', label: 'Storage' },
  { id: 'logs', label: 'Logs' },
]

export function DetailView({ id, tab }: { id: string; tab: DetailTab }) {
  const instance = useDatabasesStore((s) => s.instances.find((i) => i.id === id))
  const status = useDatabasesStore((s) => s.status[id])
  const open = useDatabasesStore((s) => s.open)
  const close = useDatabasesStore((s) => s.closeDetail)
  const [editing, setEditing] = useState(false)
  if (!instance) return null
  const online = status?.state === 'online'
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-border px-4 pt-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button size="icon-sm" variant="ghost" aria-label="Back" onClick={close}>
            <ArrowLeft />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">{instance.name}</h1>
            <p className="truncate text-xs text-muted-foreground">
              {engineLabel(instance.engine)} {status?.version.replace(' MariaDB', '')} · <span className="font-mono">{addressOf(instance)}</span>
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <StateLabel status={status} />
            <HealthLabel health={status?.health ?? ''} />
          </div>
          <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">Last read: {formatReadTime(status?.lastSuccessAt || undefined)}</span>
            <Button size="sm" variant="ghost" className="text-xs" disabled={instance.paused} onClick={() => void attempt('Could not refresh', dbApi.refresh(id))}>
              <RefreshCcw /> Refresh
            </Button>
            <Button size="sm" variant="outline" className="text-xs" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          </div>
        </div>
        <Tabs value={tab} onValueChange={(t) => open(id, t as DetailTab)}>
          <TabsList variant="line" className="-ml-1.5">
            {TABS.map((t) => (
              <TabsTrigger key={t.id} value={t.id} className="px-2 text-xs">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      {tab === 'metrics' ? (
        <Metrics instance={instance} />
      ) : (
        <Page>
          {status?.problem && <Problem>{status.problem}</Problem>}
          {status?.state === 'auth' && <PasswordForm instance={instance} />}
          {tab === 'overview' && <Overview instance={instance} status={status} />}
          {tab === 'queries' && <QueryTiles id={id} />}
          {tab === 'storage' && (
            <>
              <FilesystemPanel instances={[instance]} />
              {status && <BackupPanel backup={status.backup} />}
            </>
          )}
          {tab === 'replication' && <Replication id={id} status={status} />}
          {tab === 'logs' ? <LogPanel id={id} /> : tab !== 'overview' && online && <SectionTables key={tab} id={id} section={tab} />}
          {tab === 'overview' && online && <SectionTables id={id} section="configuration" />}
        </Page>
      )}
      {editing && <DatabaseDialog instance={instance} onClose={() => setEditing(false)} />}
    </div>
  )
}

const GROUPS: { title: string; metrics: string[] }[] = [
  { title: 'Machine', metrics: ['cpu_pct', 'mem_pct', 'disk_pct', 'disk_read_bps', 'disk_write_bps', 'disk_read_iops', 'disk_write_iops', 'disk_latency_ms'] },
  { title: 'Queries', metrics: ['qps', 'latency_ms', 'cache_hit_pct', 'slow_queries', 'blocked', 'deadlocks'] },
  { title: 'Connections and size', metrics: ['connections', 'connections_active', 'connections_max', 'databases', 'size_bytes', 'wal_bytes'] },
]

const MONGODB = { title: 'MongoDB', metrics: ['engine_mem_bytes', 'reads_ps', 'inserts_ps', 'updates_ps', 'deletes_ps', 'cache_used_bytes', 'cache_max_bytes', 'replication_lag_s'] }

function Overview({ instance, status }: { instance: Instance; status: Status | undefined }) {
  const alerts = useDatabasesStore((s) => s.alerts)
  const open = alerts.filter((a) => a.instanceId === instance.id && isOpen(a))
  const route = { direct: 'Direct', ssh: 'Through an SSH server', kubernetes: `Kubernetes, ${instance.kubeContext}` }[instance.route]
  const uri = readUri(instance.uri)
  const facts: [string, React.ReactNode][] = [
    ['Engine', engineLabel(instance.engine)],
    ['Version', status?.version || 'N/A'],
    ...(uri
      ? ([['Connection URI', <span className="font-mono text-xs break-all">{uri.rest}</span>], ['URI type', URI_KIND[uri.kind]]] as [string, React.ReactNode][])
      : ([['Host name or IP', <span className="font-mono text-xs">{instance.host}</span>], ['Port', instance.port]] as [string, React.ReactNode][])),
    ['Connection', route],
    ['Encryption', { off: uri ? (uri.tls ? 'TLS, by the URI' : 'Off') : 'Off', require: 'TLS', verify: 'TLS, certificate checked' }[instance.tls]],
    ['Uptime', <MetricValue status={status} metric="uptime_s" />],
    ['Replication role', roleLabel(status?.replication.role ?? '')],
    ['Environment', instance.environment || '–'],
    ['Database directory', <span className="font-mono text-xs break-all">{status?.dataDir || 'N/A'}</span>],
    ['Password', { keyring: 'In the system keyring', memory: 'In memory, until the application closes' }[status?.secretIn ?? ''] ?? 'None'],
    ['Read every', `${instance.intervalSeconds} s`],
  ]
  return (
    <>
      {status?.hostProblem && <Problem>CPU, RAM and disk: {status.hostProblem}</Problem>}
      {open.length > 0 && (
        <Panel title="Active alerts">
          <ul>
            {open.map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </ul>
        </Panel>
      )}
      {(instance.engine === 'mongodb' ? [...GROUPS, MONGODB] : GROUPS).map((g) => (
        <section key={g.title} aria-label={g.title} className="space-y-2">
          <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{g.title}</h2>
          <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
            {g.metrics.map((m) => (
              <Tile key={m} label={metricLabel(m)} value={<MetricValue status={status} metric={m} />} />
            ))}
          </div>
        </section>
      ))}
      <Panel title="Server information">
        <dl className="grid gap-x-6 gap-y-2 p-3 text-sm @2xl:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label} className="flex min-w-0 gap-3">
              <dt className="w-36 shrink-0 text-xs leading-5 text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
    </>
  )
}

function Replication({ id, status }: { id: string; status: Status | undefined }) {
  const cluster = useDatabasesStore((s) => s.clusters.find((c) => c.nodes.some((n) => n.instanceId === id)))
  if (cluster) return <ClusterDetail cluster={cluster} />
  return <p className="text-xs text-muted-foreground">{status?.replication.problem || (status?.replication.kind ? 'This server is monitored more than once. Clusters shows its cluster.' : 'This database does not replicate.')}</p>
}

function Metrics({ instance }: { instance: Instance }) {
  const [range, setRange] = useState<Range>({ id: '1h', from: '', to: '' })
  const status = useDatabasesStore((s) => s.status[instance.id])
  const entities = useMemo(() => [{ id: instance.id, label: instance.name, members: [instance.id] }], [instance.id, instance.name])
  // What this engine has beyond what they all have, in the order it is listed.
  const extra = EXTRA.filter((m) => status?.metrics?.[m] !== undefined).join()
  const metrics = useMemo(() => [...CHARTS, ...(extra ? extra.split(',') : [])], [extra])
  return (
    <>
      <div className="flex shrink-0 justify-end px-4 pt-3">
        <RangePicker range={range} onChange={setRange} />
      </div>
      <Charts entities={entities} metrics={metrics} range={range} exportable />
    </>
  )
}

const EXTRA = [
  'reads_ps', 'inserts_ps', 'updates_ps', 'deletes_ps', 'cache_used_bytes', 'disk_latency_ms', 'disk_busy_pct', 'connections_active', 'slow_queries', 'blocked', 'errors_ps', 'tps', 'rows_read_ps', 'rows_written_ps', 'wal_bps', 'engine_mem_bytes',
  'memory_limit_pct', 'keys', 'parts', 'merges', 'mutations_pending', 'replication_queue', 'galera_flow_control',
]
