import type { Column } from './table'
import { useDatabasesStore } from '@/store/databases'
import type { Instance, Status } from './api'
import { ClusterDetail } from './ClustersView'
import { engineLabel, roleLabel } from './format'
import { HealthLabel, MetricValue, Page, PagedTable, Panel, Tone } from './parts'

type Row = { instance: Instance; status: Status }

const COLUMNS: Column<Row>[] = [
  { id: 'name', header: 'Server Name', cell: (r) => <span className="font-medium">{r.instance.name}</span>, sort: (r) => r.instance.name },
  { id: 'kind', header: 'Technology', cell: (r) => r.status.replication.kind || engineLabel(r.instance.engine), sort: (r) => r.status.replication.kind },
  { id: 'role', header: 'Role', cell: (r) => roleLabel(r.status.replication.role), sort: (r) => r.status.replication.role },
  { id: 'upstream', header: 'Replicates From', cell: (r) => <span className="font-mono text-xs">{r.status.replication.upstream || '–'}</span> },
  { id: 'mode', header: 'Mode', cell: (r) => r.status.replication.mode || 'N/A' },
  {
    id: 'state',
    header: 'Replication',
    cell: ({ status }) => {
      if (status.state !== 'online') return <Tone tone="none">Unknown</Tone>
      const broken = status.metrics?.replication_broken
      if (broken === undefined) return <Tone tone="none" title={status.replication.problem}>N/A</Tone>
      return broken > 0 ? <Tone tone="bad" title={status.replication.problem}>Broken</Tone> : <Tone tone="good">Running</Tone>
    },
  },
  { id: 'lag', header: 'Lag', cell: (r) => <MetricValue status={r.status} metric="replication_lag_s" />, sort: (r) => r.status.metrics?.replication_lag_s ?? -1 },
  { id: 'bytes', header: 'Lag In WAL', cell: (r) => <MetricValue status={r.status} metric="replication_lag_bytes" />, sort: (r) => r.status.metrics?.replication_lag_bytes ?? -1 },
  { id: 'health', header: 'Health', cell: (r) => <HealthLabel health={r.status.health} />, sort: (r) => r.status.health },
]

export function ReplicationView() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const clusters = useDatabasesStore((s) => s.clusters)
  const open = useDatabasesStore((s) => s.open)
  const rows = instances.flatMap((instance) => {
    const st = status[instance.id]
    return st?.replication.kind ? [{ instance, status: st }] : []
  })
  return (
    <Page>
      <h1 className="sr-only">Replication and high availability</h1>
      <Panel title="Replication">
        <PagedTable
          label="Replication"
          columns={COLUMNS}
          rows={rows}
          rowKey={(r) => r.instance.id}
          onRowClick={(r) => open(r.instance.id, 'replication')}
          empty="None of the databases replicates."
        />
      </Panel>
      {clusters.map((c) => (
        <ClusterDetail key={c.id} cluster={c} />
      ))}
    </Page>
  )
}
