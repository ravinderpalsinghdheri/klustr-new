import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ColumnControls } from '@/features/_shared/ColumnControls'
import { useServersStore } from '@/store/servers'
import { inGroup, matchesFilter, matchesQuery, type StatusFilter } from './health'
import { FilterInput, ViewHeader } from './parts'
import { ServerDetailPanel } from './ServerDetailPanel'
import { RefreshControls } from './RefreshControls'
import { ServerDialog } from './ServerDialog'
import type { Row } from './serverCells'
import { useServerColumns } from './serverColumns'
import { FilterChips, ServersTable } from './ServersTable'

export function AllServersView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const group = useServersStore((s) => s.group)
  const selectedId = useServersStore((s) => s.selectedId)
  const loaded = useServersStore((s) => s.loaded)
  const select = useServersStore((s) => s.select)
  const { columns, table, reset } = useServerColumns()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [dialog, setDialog] = useState<'add' | 'edit' | null>(null)

  const rows = useMemo<Row[]>(
    () =>
      servers
        .filter((s) => inGroup(s, group))
        .map((server) => ({ server, status: status[server.id], updates: updates[server.id] })),
    [servers, status, updates, group],
  )
  const count = (f: StatusFilter) => rows.filter((r) => matchesFilter(f, r.status, r.updates)).length
  const visible = rows.filter((r) => matchesFilter(filter, r.status, r.updates) && matchesQuery(r.server, query))
  const selected = servers.find((s) => s.id === selectedId)

  return (
    <div className="@container relative flex min-w-0 flex-1 overflow-hidden">
      <div className="@container flex min-w-0 flex-1 flex-col">
        <ViewHeader
          title="Servers"
          below={
            <div className="flex flex-wrap items-center gap-2">
              <FilterChips<StatusFilter>
                label="Filter by status"
                value={filter}
                onChange={setFilter}
                options={[
                  { id: 'all', label: 'All', count: count('all') },
                  { id: 'online', label: 'Online', count: count('online') },
                  { id: 'warning', label: 'Warning', count: count('warning'), className: 'text-amber-600 dark:text-amber-400' },
                  { id: 'offline', label: 'Offline', count: count('offline'), className: 'text-destructive' },
                  { id: 'updates', label: 'Needs updates', count: count('updates') },
                ]}
              />
              <RefreshControls serverIds={rows.map((r) => r.server.id)} />
            </div>
          }
        >
          <FilterInput value={query} onChange={setQuery} placeholder="Filter by name, IP or tag" />
          {/* WebKitGTK delivers no dragover or drop for a drag that carries no data, and the menu sets none. */}
          <span className="contents" onDragStart={(e) => e.dataTransfer.setData('application/x-klustr-column', '1')}>
            <ColumnControls table={table} onReset={reset} />
          </span>
          <Button size="sm" onClick={() => setDialog('add')}>
            <Plus />
            Add server
          </Button>
        </ViewHeader>
        <ServersTable
          label="Servers"
          columns={columns}
          rows={visible}
          rowKey={(r) => r.server.id}
          selectedKey={selectedId}
          onRowClick={(r) => select(r.server.id)}
          empty={
            !loaded
              ? 'Loading…'
              : servers.length === 0
                ? 'No servers yet. Add one to start.'
                : 'No servers match.'
          }
        />
      </div>
      {selected && <ServerDetailPanel key={selected.id} server={selected} onEdit={() => setDialog('edit')} />}
      {dialog === 'add' && <ServerDialog server={null} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && selected && <ServerDialog server={selected} onClose={() => setDialog(null)} />}
    </div>
  )
}
