import { useState } from 'react'
import { Plus, RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { FilterInput, ViewHeader } from '@/features/servers/parts'
import { FilterChips } from '@/features/servers/ServersTable'
import { listCount } from '@/features/servers/health'
import { useDatabasesStore } from '@/store/databases'
import { attempt } from './actions'
import { dbApi } from './api'
import { DatabaseDialog } from './DatabaseDialog'
import { ENGINES, matches } from './format'
import { InstanceTable } from './InstanceTable'

type HealthFilter = 'all' | 'healthy' | 'warning' | 'critical' | 'unknown'

export function DatabaseServersView() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const [query, setQuery] = useState('')
  const [engine, setEngine] = useState('all')
  const [health, setHealth] = useState<HealthFilter>('all')
  const [adding, setAdding] = useState(false)
  const kind = (id: string): HealthFilter => {
    const h = status[id]?.health
    return h === 'healthy' || h === 'warning' ? h : h === 'critical' || h === 'offline' ? 'critical' : 'unknown'
  }
  const found = instances.filter((i) => (engine === 'all' || i.engine === engine) && matches(i, status[i.id], query))
  const shown = found.filter((i) => health === 'all' || kind(i.id) === health)
  const count = (h: HealthFilter) => found.filter((i) => kind(i.id) === h).length
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <ViewHeader
        title="Database servers"
        count={listCount(shown.length, instances.length, 'database server')}
        below={
          <FilterChips
            label="Health"
            value={health}
            onChange={setHealth}
            options={[
              { id: 'all', label: 'All', count: found.length },
              { id: 'healthy', label: 'Healthy', count: count('healthy') },
              { id: 'warning', label: 'Warning', count: count('warning') },
              { id: 'critical', label: 'Critical', count: count('critical') },
              { id: 'unknown', label: 'Unknown', count: count('unknown') },
            ]}
          />
        }
      >
        <OptionSelect
          label="Engine"
          size="sm"
          className="w-32 text-xs text-foreground"
          options={[{ id: 'all', label: 'All engines' }, ...ENGINES.map(({ id, label }) => ({ id, label }))]}
          value={engine}
          onChange={setEngine}
        />
        <FilterInput value={query} onChange={setQuery} placeholder="Filter databases" />
        <Button
          size="sm"
          variant="ghost"
          className="text-xs"
          onClick={() => void attempt('Could not refresh', Promise.all(instances.filter((i) => !i.paused).map((i) => dbApi.refresh(i.id))))}
        >
          <RefreshCcw /> Refresh metrics
        </Button>
        <Button size="sm" onClick={() => setAdding(true)}>
          <Plus /> Add database
        </Button>
      </ViewHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <InstanceTable instances={shown} menu />
      </div>
      {adding && <DatabaseDialog instance={null} onClose={() => setAdding(false)} />}
    </div>
  )
}
