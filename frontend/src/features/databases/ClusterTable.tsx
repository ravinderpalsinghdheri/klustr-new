import type { Column } from './table'
import { useDatabasesStore } from '@/store/databases'
import type { Cluster } from './api'
import { engineLabel, formatMetric, roles } from './format'
import { HealthLabel, NotAvailable, PagedTable, Percent } from './parts'

const value = (c: Cluster, metric: string) => {
  const v = c.metrics?.[metric]
  return v === undefined ? <NotAvailable /> : <span className="whitespace-nowrap tabular-nums">{formatMetric(metric, v)}</span>
}
const percent = (c: Cluster, metric: string) => {
  const v = c.metrics?.[metric]
  return v === undefined ? <NotAvailable /> : <Percent value={v} />
}
const sort = (metric: string) => (c: Cluster) => c.metrics?.[metric] ?? -1

const COLUMNS: Column<Cluster>[] = [
  { id: 'name', header: 'Cluster Name', cell: (c) => <span className="font-medium">{c.name}</span>, sort: (c) => c.name },
  {
    id: 'kind',
    header: 'Technology',
    cell: (c) => (
      <div className="min-w-28">
        <p>{engineLabel(c.engine)}</p>
        <p className="text-[11px] text-muted-foreground">{c.kind || 'No replication found'}</p>
      </div>
    ),
    sort: (c) => c.kind,
  },
  { id: 'nodes', header: 'Nodes', cell: (c) => <span className="tabular-nums">{c.nodes.length}</span>, sort: (c) => c.nodes.length },
  { id: 'roles', header: 'Primary/Replica Roles', cell: (c) => <span className="whitespace-nowrap">{roles(c)}</span> },
  { id: 'health', header: 'Status', cell: (c) => <HealthLabel health={c.health} />, sort: (c) => c.health },
  { id: 'lag', header: 'Replication Lag', cell: (c) => value(c, 'replication_lag_s'), sort: sort('replication_lag_s') },
  { id: 'cpu', header: 'Avg CPU', cell: (c) => percent(c, 'cpu_pct'), sort: sort('cpu_pct') },
  { id: 'ram', header: 'RAM Usage', cell: (c) => percent(c, 'mem_pct'), sort: sort('mem_pct') },
  { id: 'disk', header: 'Disk Usage', cell: (c) => percent(c, 'disk_pct'), sort: sort('disk_pct') },
  { id: 'qps', header: 'Query Throughput', cell: (c) => value(c, 'qps'), sort: sort('qps') },
]

export function ClusterTable({ onSelect }: { onSelect?: (id: string) => void }) {
  const clusters = useDatabasesStore((s) => s.clusters)
  const setView = useDatabasesStore((s) => s.setView)
  return (
    <PagedTable
      label="Database clusters"
      columns={COLUMNS}
      rows={clusters}
      rowKey={(c) => c.id}
      onRowClick={(c) => (onSelect ? onSelect(c.id) : setView('clusters'))}
      empty="No clusters. Databases that replicate from each other show here by themselves."
      pageSize={10}
    />
  )
}
