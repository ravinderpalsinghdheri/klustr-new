import type { Column } from './table'
import { useDatabasesStore } from '@/store/databases'
import type { Instance, Status } from './api'
import { addressOf, engineLabel, formatUnit, roleLabel, total, whyMissing } from './format'
import { HealthLabel, MetricValue, NotAvailable, PagedTable, PercentCell, StateLabel } from './parts'
import { InstanceMenu } from './InstanceMenu'

type Row = { instance: Instance; status: Status | undefined }
const RANK: Record<string, number> = { offline: 0, critical: 1, warning: 2, unknown: 3, healthy: 4 }
const by = (metric: string) => (r: Row) => r.status?.metrics?.[metric] ?? -1

const COLUMNS: Column<Row>[] = [
  {
    id: 'name',
    header: 'Server Name',
    cell: ({ instance: i }) => (
      <div className="max-w-44 min-w-24">
        <p className="truncate font-medium" title={i.name}>
          {i.name}
        </p>
        <p className="truncate font-mono text-[11px] text-muted-foreground" title={addressOf(i)}>
          {addressOf(i)}
        </p>
      </div>
    ),
    sort: (r) => r.instance.name,
  },
  { id: 'engine', header: 'Engine', cell: (r) => <span className="whitespace-nowrap">{engineLabel(r.instance.engine)}</span>, sort: (r) => engineLabel(r.instance.engine) },
  { id: 'version', header: 'Version', cell: (r) => (r.status?.version ? <span className="whitespace-nowrap">{r.status.version.replace(' MariaDB', '')}</span> : <NotAvailable />), sort: (r) => r.status?.version ?? '' },
  { id: 'state', header: 'Connection', cell: (r) => <StateLabel status={r.status} />, sort: (r) => r.status?.state ?? '' },
  { id: 'cpu', header: 'CPU', cell: (r) => <PercentCell status={r.status} metric="cpu_pct" />, sort: by('cpu_pct') },
  { id: 'ram', header: 'RAM', cell: (r) => <PercentCell status={r.status} metric="mem_pct" />, sort: by('mem_pct') },
  { id: 'disk', header: 'Disk Usage', cell: (r) => <PercentCell status={r.status} metric="disk_pct" />, sort: by('disk_pct') },
  {
    id: 'io',
    header: 'Disk I/O',
    cell: ({ status }) => {
      const v = total([status], 'disk_read_bps', 'disk_write_bps')
      return v === null ? <NotAvailable why={whyMissing(status, 'disk_read_bps')} /> : <span className="whitespace-nowrap tabular-nums">{formatUnit(v, 'bps')}</span>
    },
    sort: (r) => total([r.status], 'disk_read_bps', 'disk_write_bps') ?? -1,
  },
  { id: 'connections', header: 'Connections', cell: (r) => <MetricValue status={r.status} metric="connections" />, sort: by('connections') },
  { id: 'role', header: 'Replication Role', cell: (r) => <span>{roleLabel(r.status?.replication.role ?? '')}</span>, sort: (r) => r.status?.replication.role ?? '' },
  { id: 'health', header: 'Health', cell: (r) => <HealthLabel health={r.status?.health ?? ''} />, sort: (r) => RANK[r.status?.health ?? 'unknown'] ?? 3 },
]

const MENU: Column<Row> = { id: 'menu', header: '', cell: (r) => <InstanceMenu instance={r.instance} />, className: 'w-8' }

export function InstanceTable({ instances, pageSize, menu }: { instances: Instance[]; pageSize?: number; menu?: boolean }) {
  const status = useDatabasesStore((s) => s.status)
  const open = useDatabasesStore((s) => s.open)
  return (
    <PagedTable
      label="Database servers"
      columns={menu ? [...COLUMNS, MENU] : COLUMNS}
      rows={instances.map((instance) => ({ instance, status: status[instance.id] }))}
      rowKey={(r) => r.instance.id}
      onRowClick={(r) => open(r.instance.id)}
      empty="No database matches"
      pageSize={pageSize}
    />
  )
}
