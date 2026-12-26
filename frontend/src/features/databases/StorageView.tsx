import { useState } from 'react'
import type { Column } from './table'
import { formatBytes } from '@/features/servers/health'
import { useDatabasesStore } from '@/store/databases'
import type { Filesystem, Instance } from './api'
import { Charts } from './AnalyticsView'
import { formatUnit, whyMissing, type Unit } from './format'
import { Empty, MetricValue, NotAvailable, Page, PagedTable, Panel, Percent, Tile } from './parts'
import { RangePicker } from './RangePicker'
import { useEntities, type Range } from './useHistory'

type Row = { key: string; instance: Instance; fs: Filesystem }

const optional = (v: number | null, unit: Unit) =>
  v === null ? <NotAvailable why="Not measured for this filesystem, or no reading to compare with yet" /> : <span className="whitespace-nowrap tabular-nums">{formatUnit(v, unit)}</span>

const Badge = ({ children }: { children: string }) => <span className="rounded bg-primary/15 px-1.5 py-px text-[10px] font-medium whitespace-nowrap text-primary">{children}</span>

const FS_COLUMNS: Column<Row>[] = [
  {
    id: 'mount',
    header: 'Mount',
    cell: ({ fs }) => (
      <div className="flex min-w-32 flex-wrap items-center gap-1.5">
        <span className="font-mono text-xs break-all">{fs.mount}</span>
        {fs.data && <Badge>Database files</Badge>}
        {fs.new && <Badge>New</Badge>}
      </div>
    ),
    sort: (r) => r.fs.mount,
  },
  { id: 'type', header: 'Type', cell: (r) => <span title={r.fs.device}>{r.fs.type}</span>, sort: (r) => r.fs.type },
  { id: 'total', header: 'Total', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatBytes(r.fs.totalBytes)}</span>, sort: (r) => r.fs.totalBytes },
  { id: 'used', header: 'Used', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatBytes(r.fs.usedBytes)}</span>, sort: (r) => r.fs.usedBytes },
  { id: 'free', header: 'Free', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatBytes(r.fs.freeBytes)}</span>, sort: (r) => r.fs.freeBytes },
  { id: 'percent', header: 'Used %', cell: (r) => <Percent value={r.fs.usedPercent} />, sort: (r) => r.fs.usedPercent },
  { id: 'read', header: 'Read', cell: (r) => optional(r.fs.readBps, 'bps'), sort: (r) => r.fs.readBps ?? -1 },
  { id: 'write', header: 'Write', cell: (r) => optional(r.fs.writeBps, 'bps'), sort: (r) => r.fs.writeBps ?? -1 },
  { id: 'iops', header: 'IOPS', cell: (r) => optional(r.fs.iops, 'rate'), sort: (r) => r.fs.iops ?? -1 },
  { id: 'latency', header: 'Latency', cell: (r) => optional(r.fs.latencyMs, 'ms'), sort: (r) => r.fs.latencyMs ?? -1 },
]
const SERVER: Column<Row> = { id: 'server', header: 'Server', cell: (r) => <span className="font-medium whitespace-nowrap">{r.instance.name}</span>, sort: (r) => r.instance.name }

export function FilesystemPanel({ instances }: { instances: Instance[] }) {
  const status = useDatabasesStore((s) => s.status)
  const rows = instances.flatMap((instance) => (status[instance.id]?.filesystems ?? []).map((fs) => ({ key: `${instance.id} ${fs.mount}`, instance, fs })))
  const one = instances.length === 1
  return (
    <Panel title="Mounted filesystems">
      {rows.length === 0 ? (
        <Empty>N/A. {(one && whyMissing(status[instances[0].id], 'disk_pct')) || 'No server gives figures of its disks.'}</Empty>
      ) : (
        <PagedTable label="Mounted filesystems" columns={one ? FS_COLUMNS : [SERVER, ...FS_COLUMNS]} rows={rows} rowKey={(r) => r.key} empty="" />
      )}
    </Panel>
  )
}

export function StorageView() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const open = useDatabasesStore((s) => s.open)
  const [range, setRange] = useState<Range>({ id: '24h', from: '', to: '' })
  const entities = useEntities(instances.slice(0, 8), NONE)
  const sizes: Column<Instance>[] = [
    { id: 'name', header: 'Server Name', cell: (i) => <span className="font-medium">{i.name}</span>, sort: (i) => i.name },
    { id: 'dir', header: 'Database Directory', cell: (i) => (status[i.id]?.dataDir ? <span className="font-mono text-xs break-all">{status[i.id].dataDir}</span> : <NotAvailable why="The account may not see it, or the database keeps nothing on disk." />) },
    ...(['size_bytes', 'wal_bytes', 'disk_free_bytes'] as const).map((m, n) => ({
      id: m,
      header: ['Database Size', 'WAL, Binary Log Or Oplog', 'Available Capacity'][n],
      cell: (i: Instance) => <MetricValue status={status[i.id]} metric={m} />,
      sort: (i: Instance) => status[i.id]?.metrics?.[m] ?? -1,
    })),
  ]
  const isNew = instances.reduce((n, i) => n + (status[i.id]?.filesystems.filter((f) => f.new).length ?? 0), 0)
  return (
    <Page>
      <h1 className="sr-only">Storage and capacity</h1>
      {isNew > 0 && <Tile label="Newly mounted in the last day" value={isNew} />}
      <FilesystemPanel instances={instances} />
      <Panel title="Database storage">
        <PagedTable label="Database storage" columns={sizes} rows={instances} rowKey={(i) => i.id} onRowClick={(i) => open(i.id, 'storage')} empty="" />
      </Panel>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Growth</h2>
        <RangePicker range={range} onChange={setRange} />
      </div>
      <div className="-m-4 flex">
        <Charts entities={entities} metrics={GROWTH} range={range} />
      </div>
    </Page>
  )
}

const NONE: never[] = []
const GROWTH = ['size_bytes', 'wal_bytes', 'disk_pct', 'disk_free_bytes']
