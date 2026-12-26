import { useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ViewHeader } from '@/features/servers/parts'
import { useDatabasesStore } from '@/store/databases'
import { exportCSV } from './actions'
import { CHARTS, metricLabel, METRICS } from './format'
import { MAX_LINES } from './chart'
import { LineChart } from './LineChart'
import { Page } from './parts'
import { RangePicker } from './RangePicker'
import { linesFor, useEntities, useHistory, type Entity, type Range } from './useHistory'

export function AnalyticsView() {
  const instances = useDatabasesStore((s) => s.instances)
  const clusters = useDatabasesStore((s) => s.clusters)
  const entities = useEntities(instances, clusters)
  const [range, setRange] = useState<Range>({ id: '1h', from: '', to: '' })
  const [picked, setPicked] = useState<string[] | null>(null)
  const chosen = useMemo(
    () => (picked ? entities.filter((e) => picked.includes(e.id)) : entities.slice(0, Math.min(4, instances.length))),
    [picked, entities, instances.length],
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title="Performance analytics" count={`Comparing ${chosen.length} of up to ${MAX_LINES}`}>
        <Compare entities={entities} chosen={chosen.map((e) => e.id)} onChange={setPicked} />
        <RangePicker range={range} onChange={setRange} />
      </ViewHeader>
      <Charts entities={chosen} metrics={CHARTS} range={range} exportable />
    </div>
  )
}

function Compare({ entities, chosen, onChange }: { entities: Entity[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="text-xs text-foreground">
          Servers and clusters
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-80 w-72 overflow-y-auto p-1">
        {entities.map((e) => (
          <label key={e.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/50">
            <Checkbox
              checked={chosen.includes(e.id)}
              disabled={!chosen.includes(e.id) && chosen.length >= MAX_LINES}
              onChange={() => onChange(chosen.includes(e.id) ? chosen.filter((id) => id !== e.id) : [...chosen, e.id])}
            />
            <span className="truncate">{e.label}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  )
}

export function Charts({ entities, metrics, range, exportable }: { entities: Entity[]; metrics: string[]; range: Range; exportable?: boolean }) {
  const ids = [...new Set(entities.flatMap((e) => e.members))]
  const { data, error } = useHistory(ids, metrics, range)
  const charts = useMemo(() => metrics.map((m) => ({ metric: m, lines: linesFor(entities, m, data?.series ?? []) })), [metrics, entities, data])
  const save = () =>
    exportCSV('database-metrics.csv', [
      ['Time', 'Metric', 'Unit', 'Name', 'Value'],
      ...charts.flatMap(({ metric, lines }) =>
        lines.flatMap((l) => l.points.filter((p) => p.value !== null).map((p) => [new Date(p.time * 1000).toISOString(), metricLabel(metric), METRICS[metric].unit, l.label, p.value])),
      ),
    ])
  return (
    <Page>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {entities.length === 0 && <p className="text-xs text-muted-foreground">Choose at least one server or cluster.</p>}
      <div className="grid gap-3 @3xl:grid-cols-2">
        {entities.length > 0 &&
          charts.map(({ metric, lines }) => (
            <LineChart key={metric} title={metricLabel(metric)} unit={METRICS[metric].unit} lines={lines} from={data?.from ?? 0} to={data?.to ?? 1} />
          ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <p>Figures are only collected while the application runs. They are kept for 7 days in full and for 90 days as 5-minute averages.</p>
        {exportable && (
          <Button size="xs" variant="outline" disabled={!data || entities.length === 0} onClick={() => void save()}>
            <Download /> Export as CSV
          </Button>
        )}
      </div>
    </Page>
  )
}
