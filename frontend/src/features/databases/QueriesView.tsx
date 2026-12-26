import { ViewHeader } from '@/features/servers/parts'
import { useDatabasesStore } from '@/store/databases'
import { InstancePicker } from './InstancePicker'
import { useInstanceChoice } from './useInstanceChoice'
import { MetricValue, Page, Tile } from './parts'
import { SectionTables } from './SectionTables'
import { metricLabel } from './format'

const QUERY_TILES = ['qps', 'latency_ms', 'slow_queries', 'longest_query_s', 'errors_ps', 'blocked', 'deadlocks', 'tps']

export function QueryTiles({ id }: { id: string }) {
  const status = useDatabasesStore((s) => s.status[id])
  return (
    <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
      {QUERY_TILES.map((m) => (
        <Tile key={m} label={metricLabel(m)} value={<MetricValue status={status} metric={m} />} />
      ))}
    </div>
  )
}

export function QueriesView() {
  const [instance, choose] = useInstanceChoice()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title="Query monitoring" count="Values in queries are hidden. Nothing here can change or stop a query.">
        <InstancePicker value={instance.id} onChange={choose} />
      </ViewHeader>
      <Page>
        <QueryTiles id={instance.id} />
        <SectionTables key={instance.id} id={instance.id} section="queries" />
      </Page>
    </div>
  )
}
