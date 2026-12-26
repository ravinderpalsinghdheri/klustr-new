import { useMemo, useState } from 'react'
import { CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isOpen, useDatabasesStore } from '@/store/databases'
import { average, formatMetric, formatUnit, onePerMachine, total } from './format'
import { AlertRow } from './AlertRow'
import { ClusterTable } from './ClusterTable'
import { InstanceTable } from './InstanceTable'
import { MAX_LINES } from './chart'
import { LineChart } from './LineChart'
import { Empty, Page, Panel, Tile } from './parts'
import { RangePicker } from './RangePicker'
import { entitiesOf, linesFor, useHistory, type Range } from './useHistory'

export function OverviewView() {
  const instances = useDatabasesStore((s) => s.instances)
  const statusById = useDatabasesStore((s) => s.status)
  const clusters = useDatabasesStore((s) => s.clusters)
  const alerts = useDatabasesStore((s) => s.alerts)
  const setView = useDatabasesStore((s) => s.setView)
  const statuses = instances.map((i) => statusById[i.id])
  const machines = onePerMachine(instances).map((i) => statusById[i.id])
  const count = (...health: string[]) => statuses.filter((s) => s && health.includes(s.health)).length
  const open = alerts.filter(isOpen)
  const avg = (metric: string) => {
    const v = average(machines, metric)
    return v === null ? 'N/A' : formatMetric(metric, v)
  }
  const sum = (unit: 'number' | 'rate', metric: string) => {
    const v = total(statuses, metric)
    return v === null ? 'N/A' : formatUnit(v, unit)
  }
  const io = total(machines, 'disk_read_bps', 'disk_write_bps')
  const critical = count('critical', 'offline')
  const warning = count('warning')
  return (
    <Page>
      <h1 className="sr-only">Database overview</h1>
      <div className="grid grid-cols-3 gap-3 @3xl:grid-cols-4 @5xl:grid-cols-6">
        <Tile label="Total Database Servers" value={instances.length} />
        <Tile label="Total Clusters" value={clusters.length} />
        <Tile label="Total Databases" value={sum('number', 'databases')} />
        <Tile label="Healthy Servers" value={count('healthy')} tone={count('healthy') > 0 ? 'good' : undefined} />
        <Tile label="Warning Servers" value={warning} tone={warning > 0 ? 'warning' : undefined} />
        <Tile label="Critical Servers" value={critical} tone={critical > 0 ? 'bad' : undefined} note="Critical alerts, and servers that are offline" />
        <Tile label="Active Connections" value={sum('number', 'connections')} note="Open connections of all databases" />
        <Tile label="Queries Per Second" value={sum('rate', 'qps')} />
        <Tile label="Average CPU Usage" value={avg('cpu_pct')} />
        <Tile label="Average RAM Usage" value={avg('mem_pct')} />
        <Tile label="Average Disk Usage" value={avg('disk_pct')} />
        <Tile label="Disk I/O Throughput" value={io === null ? 'N/A' : formatUnit(io, 'bps')} note="Read and written. Databases on the same machine count once." />
      </div>
      <Panel title="Database servers">
        <InstanceTable instances={instances} pageSize={10} />
      </Panel>
      <Panel title="Database clusters">
        <ClusterTable />
      </Panel>
      <Panel
        title={`Active alerts${open.length ? ` (${open.length})` : ''}`}
        action={
          <Button size="xs" variant="ghost" onClick={() => setView('alerts')}>
            Open Alert Center
          </Button>
        }
      >
        {open.length === 0 ? (
          <Empty>
            <CircleCheck className="mr-1.5 inline size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
            No active alerts
          </Empty>
        ) : (
          <ul>
            {open.slice(0, 6).map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </ul>
        )}
      </Panel>
      <OverviewCharts />
    </Page>
  )
}

function OverviewCharts() {
  const instances = useDatabasesStore((s) => s.instances)
  const [range, setRange] = useState<Range>({ id: '1h', from: '', to: '' })
  // More lines than colors cannot be told apart.
  const shown = instances.slice(0, MAX_LINES)
  const ids = shown.map((i) => i.id)
  const { data, error } = useHistory(ids, ['cpu_pct', 'mem_pct', 'disk_pct', 'disk_read_bps', 'disk_write_bps'], range)
  const entities = useMemo(() => entitiesOf(shown, []), [shown])
  const io = useMemo(() => {
    const read = linesFor(entities, 'disk_read_bps', data?.series ?? [])
    const write = linesFor(entities, 'disk_write_bps', data?.series ?? [])
    return read.map((l, i) => ({
      ...l,
      points: l.points.map((p, j) => {
        const w = write[i].points[j]?.value ?? null
        return { time: p.time, value: p.value === null || w === null ? null : p.value + w }
      }),
    }))
  }, [entities, data])
  const [from, to] = data ? [data.from, data.to] : [0, 1]
  const lines = (metric: string) => linesFor(entities, metric, data?.series ?? [])
  return (
    <section aria-label="History" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          History{instances.length > MAX_LINES && ` of the first ${MAX_LINES} servers`}
        </h2>
        <RangePicker range={range} onChange={setRange} />
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="grid gap-3 @3xl:grid-cols-2">
        <LineChart title="CPU" unit="percent" lines={lines('cpu_pct')} from={from} to={to} />
        <LineChart title="RAM" unit="percent" lines={lines('mem_pct')} from={from} to={to} />
        <LineChart title="Disk consumption" unit="percent" lines={lines('disk_pct')} from={from} to={to} />
        <LineChart title="Disk I/O, read and written" unit="bps" lines={io} from={from} to={to} />
      </div>
    </section>
  )
}
