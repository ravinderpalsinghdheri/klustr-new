import { useState } from 'react'
import { useDatabasesStore } from '@/store/databases'
import type { Cluster } from './api'
import { ClusterTable } from './ClusterTable'
import { engineLabel, formatMetric, roles } from './format'
import { HealthLabel, Page, Panel, Problem, Tile, Tone } from './parts'
import { Topology } from './Topology'

export function ClustersView() {
  const clusters = useDatabasesStore((s) => s.clusters)
  const [selected, setSelected] = useState('')
  const cluster = clusters.find((c) => c.id === selected) ?? clusters[0]
  return (
    <Page>
      <h1 className="sr-only">Database clusters</h1>
      <Panel title="Database clusters">
        <ClusterTable onSelect={setSelected} />
      </Panel>
      {cluster && <ClusterDetail cluster={cluster} />}
    </Page>
  )
}

export function ClusterDetail({ cluster: c }: { cluster: Cluster }) {
  const status = useDatabasesStore((s) => s.status)
  const metric = (name: string) => (c.metrics?.[name] === undefined ? 'N/A' : formatMetric(name, c.metrics[name]!))
  const members = c.nodes.flatMap((n) => (n.instanceId ? [status[n.instanceId]] : []))
  const largest = (name: string) => {
    const values = members.map((m) => m?.metrics?.[name]).filter((v): v is number => v !== undefined)
    return values.length ? Math.max(...values) : null
  }
  const extra =
    c.engine === 'clickhouse'
      ? ['parts', 'merges', 'mutations_pending', 'replication_queue']
      : c.engine === 'redis'
        ? ['engine_mem_bytes', 'connections', 'cluster_slots']
        : c.kind === 'Galera Cluster'
          ? ['galera_nodes', 'galera_flow_control']
          : c.engine === 'mongodb'
            ? ['wal_bytes', 'connections', 'size_bytes']
            : ['wal_bytes', 'wal_bps']
  return (
    <Panel title={`${c.name} · ${c.kind || engineLabel(c.engine)}`} action={<HealthLabel health={c.health} />}>
      <div className="space-y-4 p-3">
        <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
          <Tile label="Nodes" value={c.nodes.length} note={roles(c)} />
          <Tile label="Replication mode" value={c.mode ? c.mode[0].toUpperCase() + c.mode.slice(1) : 'N/A'} />
          <Tile label="Replication lag" value={metric('replication_lag_s')} />
          <Tile label="Query throughput" value={metric('qps')} />
          {extra.map((name) => {
            const v = largest(name)
            return <Tile key={name} label={LABELS[name]} value={v === null ? 'N/A' : formatMetric(name, v)} note="The largest of all nodes" />
          })}
        </div>
        {c.failover && (
          <p className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Failover readiness:</span>
            <Tone tone={c.failoverReady ? 'good' : 'warning'}>{c.failover}</Tone>
          </p>
        )}
        {c.phase && (
          <p className="text-xs">
            <span className="text-muted-foreground">Operator:</span> {c.phase}
          </p>
        )}
        {c.problems.map((p) => (
          <Problem key={p}>{p}</Problem>
        ))}
        <Topology cluster={c} />
        <p className="text-[11px] text-muted-foreground">Choose a node to open its metrics. A dashed one is only known from the others.</p>
      </div>
    </Panel>
  )
}

const LABELS: Record<string, string> = {
  parts: 'Parts',
  merges: 'Merges running',
  mutations_pending: 'Mutations not done',
  replication_queue: 'Replication queue',
  engine_mem_bytes: 'Memory of the database',
  connections: 'Connected clients',
  cluster_slots: 'Slots served',
  galera_nodes: 'Nodes in the component',
  galera_flow_control: 'Paused by flow control',
  wal_bytes: 'WAL, binary log or oplog',
  wal_bps: 'WAL written',
  size_bytes: 'Database size',
}
