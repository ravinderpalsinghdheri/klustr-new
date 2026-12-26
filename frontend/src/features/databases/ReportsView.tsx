import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ViewHeader } from '@/features/servers/parts'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import type { Column } from './table'
import { exportCSV } from './actions'
import { dbApi, type ReportRow } from './api'
import { engineLabel, formatMetric } from './format'
import { InstancePicker } from './InstancePicker'
import { useInstanceChoice } from './useInstanceChoice'
import { LogPanel } from './LogPanel'
import { NotAvailable, Page, PagedTable, Panel, Problem } from './parts'
import { RangePicker } from './RangePicker'
import { bounds, type Range } from './useHistory'

const pair = (metric: string) => (r: ReportRow) => {
  const s = r.metrics?.[metric]
  if (!s) return <NotAvailable />
  return (
    <span className="whitespace-nowrap tabular-nums">
      {formatMetric(metric, s.avg)} <span className="text-muted-foreground">/ {formatMetric(metric, s.max)}</span>
    </span>
  )
}
const sort = (metric: string) => (r: ReportRow) => r.metrics?.[metric]?.avg ?? -1

const COLUMNS: Column<ReportRow>[] = [
  { id: 'name', header: 'Server Name', cell: (r) => <span className="font-medium">{r.name}</span>, sort: (r) => r.name },
  { id: 'engine', header: 'Engine', cell: (r) => engineLabel(r.engine), sort: (r) => r.engine },
  { id: 'up', header: 'Availability', cell: (r) => (r.availability === null ? <NotAvailable /> : <span className="tabular-nums">{r.availability.toFixed(2)}%</span>), sort: (r) => r.availability ?? -1 },
  { id: 'cpu', header: 'CPU', cell: pair('cpu_pct'), sort: sort('cpu_pct') },
  { id: 'ram', header: 'RAM', cell: pair('mem_pct'), sort: sort('mem_pct') },
  { id: 'disk', header: 'Disk', cell: pair('disk_pct'), sort: sort('disk_pct') },
  { id: 'qps', header: 'Queries', cell: pair('qps'), sort: sort('qps') },
  { id: 'latency', header: 'Query Latency', cell: pair('latency_ms'), sort: sort('latency_ms') },
  { id: 'lag', header: 'Replication Lag', cell: pair('replication_lag_s'), sort: sort('replication_lag_s') },
  {
    id: 'growth',
    header: 'Growth',
    cell: (r) => {
      const s = r.metrics?.size_bytes
      return s ? <span className="whitespace-nowrap tabular-nums">{s.last < s.first ? '−' : '+'}{formatMetric('size_bytes', Math.abs(s.last - s.first))}</span> : <NotAvailable />
    },
  },
  { id: 'alerts', header: 'Alerts', cell: (r) => <span className="whitespace-nowrap tabular-nums">{r.alerts}{r.critical > 0 && ` (${r.critical} critical)`}</span>, sort: (r) => r.alerts },
]

export function ReportsView() {
  const [tab, setTab] = useState<'report' | 'logs'>('report')
  const [range, setRange] = useState<Range>({ id: '24h', from: '', to: '' })
  const [instance, choose] = useInstanceChoice()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title="Reports and logs" count="">
        {tab === 'report' ? <RangePicker range={range} onChange={setRange} /> : <InstancePicker value={instance.id} onChange={choose} />}
        <SegmentedSwitch
          label="Reports and logs"
          options={[
            { id: 'report', label: 'Reports' },
            { id: 'logs', label: 'Logs' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </ViewHeader>
      <Page>{tab === 'report' ? <Report range={range} /> : <LogPanel key={instance.id} id={instance.id} />}</Page>
    </div>
  )
}

function Report({ range }: { range: Range }) {
  const [rows, setRows] = useState<ReportRow[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let gone = false
    const [from, to] = bounds(range)
    const run = from < to ? dbApi.report([], new Date(from * 1000).toISOString(), new Date(to * 1000).toISOString()) : Promise.reject(new Error('Choose a start that lies before the end.'))
    run
      .then((r) => {
        if (gone) return
        setRows(r)
        setError('')
      })
      .catch((e) => !gone && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      gone = true
    }
  }, [range])
  const save = () => {
    const metrics = ['cpu_pct', 'mem_pct', 'disk_pct', 'disk_read_bps', 'disk_write_bps', 'qps', 'latency_ms', 'connections', 'cache_hit_pct', 'replication_lag_s', 'size_bytes']
    return exportCSV('database-report.csv', [
      ['Name', 'Engine', 'Readings', 'Availability %', ...metrics.flatMap((m) => [`${m} avg`, `${m} max`]), 'Alerts', 'Critical alerts', 'Backup'],
      ...rows.map((r) => [
        r.name, engineLabel(r.engine), r.samples, r.availability,
        ...metrics.flatMap((m) => [r.metrics?.[m]?.avg ?? null, r.metrics?.[m]?.max ?? null]),
        r.alerts, r.critical, r.backup || 'not watched',
      ]),
    ])
  }
  return (
    <>
      {error && <Problem>{error}</Problem>}
      <Panel
        title="Report, average / highest"
        action={
          <Button size="xs" variant="outline" disabled={rows.length === 0} onClick={() => void save()}>
            <Download /> Export as CSV
          </Button>
        }
      >
        <PagedTable label="Report" columns={COLUMNS} rows={rows} rowKey={(r) => r.instanceId} empty="Nothing was recorded in this period" />
      </Panel>
      <p className="text-xs text-muted-foreground">Covers only the time this application was running. Availability leaves out readings where the way to the database was down.</p>
    </>
  )
}
