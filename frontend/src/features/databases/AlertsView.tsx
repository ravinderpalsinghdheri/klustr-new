import { useState } from 'react'
import { Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import { FilterInput, ViewHeader } from '@/features/servers/parts'
import { DataTable } from './DataTable'
import type { Column } from './table'
import { useDatabasesStore } from '@/store/databases'
import { attempt } from './actions'
import { AlertRow } from './AlertRow'
import { dbApi, type Rule } from './api'
import { alertMessage, formatMetric, isEvent } from './format'
import { Empty, Panel } from './parts'
import { RuleDialog } from './RuleDialog'

type Tab = 'active' | 'acknowledged' | 'resolved' | 'history' | 'rules'
const PAGE = 50

export function AlertsView() {
  const alerts = useDatabasesStore((s) => s.alerts)
  const [tab, setTab] = useState<Tab>('active')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Rule | 'new' | null>(null)
  const [most, setMost] = useState(PAGE)
  const q = query.trim().toLowerCase()
  const count = (state: string) => alerts.filter((a) => a.state === state).length
  const day = 86_400_000
  const [now] = useState(() => Date.now())
  const shown = alerts.filter(
    (a) =>
      (tab === 'history' || a.state === tab) &&
      // The history has the older ones.
      (tab !== 'resolved' || now - Date.parse(a.resolvedAt) < day) &&
      (!q || `${a.instance} ${alertMessage(a)} ${a.severity}`.toLowerCase().includes(q)),
  )
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <ViewHeader title="Alert Center" count={`${count('active')} active, ${count('acknowledged')} acknowledged`}>
        {tab === 'rules' ? (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add rule
          </Button>
        ) : (
          <FilterInput value={query} onChange={setQuery} placeholder="Filter alerts" />
        )}
        <SegmentedSwitch<Tab>
          label="Alerts"
          options={[
            { id: 'active', label: 'Active' },
            { id: 'acknowledged', label: 'Acknowledged' },
            { id: 'resolved', label: 'Resolved' },
            { id: 'history', label: 'History' },
            { id: 'rules', label: 'Rules' },
          ]}
          value={tab}
          onChange={(t) => {
            setTab(t)
            setMost(PAGE)
          }}
        />
      </ViewHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === 'rules' ? (
          <Rules onEdit={setEditing} />
        ) : (
          <Panel title={{ active: 'Active alerts', acknowledged: 'Acknowledged alerts', resolved: 'Resolved in the last day', history: 'All alerts' }[tab]}>
            {shown.length === 0 ? (
              <Empty>{q ? 'No alert matches' : 'No alerts'}</Empty>
            ) : (
              <ul>
                {shown.slice(0, most).map((a) => (
                  <AlertRow key={a.id} alert={a} />
                ))}
              </ul>
            )}
            {shown.length > most && (
              <div className="border-t border-border p-2 text-center">
                <Button size="xs" variant="ghost" onClick={() => setMost(most + PAGE)}>
                  Show more
                </Button>
              </div>
            )}
          </Panel>
        )}
      </div>
      {editing && <RuleDialog rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

const threshold = (r: Rule, v: number | null) => (v === null ? '–' : isEvent(r.metric) ? 'When it happens' : `${r.below ? 'Below' : 'From'} ${formatMetric(r.metric, v)}`)

function Rules({ onEdit }: { onEdit: (rule: Rule) => void }) {
  const rules = useDatabasesStore((s) => s.rules)
  const instances = useDatabasesStore((s) => s.instances)
  const columns: Column<Rule>[] = [
    {
      id: 'on',
      header: 'On',
      cell: (r) => (
        <Checkbox
          aria-label={`${r.name} on`}
          checked={r.enabled}
          onChange={() => void attempt('Could not change the rule', dbApi.saveRule({ ...r, enabled: !r.enabled }))}
        />
      ),
      className: 'w-10',
    },
    { id: 'name', header: 'Rule', cell: (r) => <span className="font-medium">{r.name}</span>, sort: (r) => r.name },
    { id: 'warning', header: 'Warning', cell: (r) => <span className="text-amber-600 dark:text-amber-400">{threshold(r, r.warning)}</span> },
    { id: 'critical', header: 'Critical', cell: (r) => <span className="text-destructive">{threshold(r, r.critical)}</span> },
    { id: 'for', header: 'Must Last', cell: (r) => (r.forSeconds ? `${r.forSeconds} s` : 'At once') },
    { id: 'cooldown', header: 'Cooldown', cell: (r) => `${Math.round(r.cooldownSeconds / 60)} min` },
    { id: 'scope', header: 'Databases', cell: (r) => (r.instanceIds.length ? instances.filter((i) => r.instanceIds.includes(i.id)).map((i) => i.name).join(', ') || 'None left' : 'All') },
    {
      id: 'actions',
      header: '',
      className: 'w-20',
      cell: (r) => (
        <div className="flex justify-end gap-1">
          <Button size="icon-xs" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => onEdit(r)}>
            <Pencil />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={r.builtIn ? `Reset ${r.name}` : `Delete ${r.name}`}
            title={r.builtIn ? 'Back to the default values' : 'Delete'}
            onClick={() => void attempt('Could not change the rule', dbApi.removeRule(r.id), r.builtIn ? `${r.name} is back to its default` : undefined)}
          >
            {r.builtIn ? <RotateCcw /> : <Trash2 />}
          </Button>
        </div>
      ),
    },
  ]
  return (
    <Panel title="Alert rules">
      <DataTable label="Alert rules" columns={columns} rows={rules} rowKey={(r) => r.id} empty="No rules" />
    </Panel>
  )
}
