import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ColumnControls } from '@/features/_shared/ColumnControls'
import { detailLayout } from '@/features/_shared/detailLayout'
import { DetailResizeHandle } from '@/features/_shared/DetailResizeHandle'
import { useElementWidth } from '@/features/_shared/useElementWidth'
import { isEditableTarget, isOverlayOpen } from '@/lib/dom'
import { selectGroup, useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { groupNames } from './groups'
import { HEALTH_TEXT, inGroup, matchesFilter, matchesQuery, type StatusFilter } from './health'
import { FilterInput } from './parts'
import { ServerDetailPanel } from './ServerDetailPanel'
import { ServerOverview } from './ServerOverview'
import { ServerDialog } from './ServerDialog'
import type { Row } from './serverCells'
import { useServerColumns } from './serverColumns'
import { FilterChips, ServersTable } from './ServersTable'

// Beside the open details, a narrower list keeps to these columns, as the resource lists do.
const NARROW = 720
const COMPACT = ['name', 'group']

export function AllServersView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const group = useServersStore(selectGroup)
  const groups = useServersStore((s) => s.groups)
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
        .map((server) => ({ server, status: status[server.id], updates: updates[server.id], group: groupNames(groups, server.id) })),
    [servers, groups, status, updates, group],
  )
  const count = (f: StatusFilter) => rows.filter((r) => matchesFilter(f, r.status)).length
  const visible = rows.filter((r) => matchesFilter(filter, r.status) && matchesQuery(r.server, query, r.group))
  const selected = servers.find((s) => s.id === selectedId)

  const { attach, width } = useElementWidth<HTMLDivElement>()
  const savedWidth = useUIStore((s) => s.detailWidth)
  const saveWidth = useUIStore((s) => s.setDetailWidth)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [fullColumns, setFullColumns] = useState(false)
  // Not measured yet counts as wide.
  const layout = detailLayout(width || Infinity, dragWidth ?? savedWidth, expanded)
  const covered = !!selected && layout.fullWidth
  const narrow = !!selected && width > 0 && width - layout.width < NARROW
  const compact = narrow && !fullColumns

  return (
    <div
      ref={attach}
      className="flex min-w-0 flex-1 overflow-hidden"
      onKeyDown={(e) => {
        // Keys in a dialog or menu bubble here through React.
        if (e.key !== 'Escape' || !selected || e.defaultPrevented || isOverlayOpen()) return
        if (!e.currentTarget.contains(e.target as Node) || isEditableTarget(e.target)) return
        e.preventDefault()
        select(null)
      }}
    >
      <div className={covered ? 'hidden' : '@container flex min-w-0 flex-1 flex-col overflow-y-auto'}>
        {rows.length > 0 && <ServerOverview rows={rows} />}
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
          <h1 className="sr-only">Servers</h1>
          <FilterChips<StatusFilter>
            label="Filter by status"
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: 'Total Servers', count: count('all') },
              { id: 'online', label: 'Online', count: count('online') },
              { id: 'warning', label: 'Warning', count: count('warning'), className: HEALTH_TEXT.warning },
              { id: 'offline', label: 'Offline', count: count('offline'), className: HEALTH_TEXT.offline },
            ]}
          />
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <FilterInput value={query} onChange={setQuery} placeholder="Filter by name, IP or tag" />
            {narrow && (
              <Button
                size="sm"
                variant="ghost"
                className="px-2 text-xs"
                title={compact ? 'Show all columns' : 'Use compact columns'}
                onClick={() => setFullColumns(!fullColumns)}
              >
                {compact ? 'Full columns' : 'Compact'}
              </Button>
            )}
            {/* WebKitGTK delivers no dragover or drop for a drag that carries no data, and the menu sets none. */}
            <span className={compact ? 'hidden' : 'contents'} onDragStart={(e) => e.dataTransfer.setData('application/x-klustr-column', '1')}>
              <ColumnControls table={table} onReset={reset} />
            </span>
            <Button size="sm" onClick={() => setDialog('add')}>
              <Plus />
              Add server
            </Button>
          </div>
        </div>
        {/* On a low window the whole column scrolls rather than leaving the table a sliver. */}
        <div className="flex min-h-64 flex-1 flex-col">
          <ServersTable
            label="Servers"
            columns={compact ? columns.filter((c) => COMPACT.includes(c.id)) : columns}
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
      </div>
      {selected && !covered && (
        <DetailResizeHandle
          label="Resize server details"
          controls="server-detail-panel"
          width={layout.width}
          maxWidth={layout.maxWidth}
          onResize={setDragWidth}
          onCommit={(next) => {
            saveWidth(next)
            setDragWidth(null)
          }}
        />
      )}
      {selected && (
        <div className="flex min-w-0 shrink-0" style={{ width: covered ? '100%' : layout.width }}>
          <ServerDetailPanel
            key={selected.id}
            server={selected}
            expanded={covered}
            onToggleExpanded={layout.canSplit ? () => setExpanded(!expanded) : undefined}
            onEdit={() => setDialog('edit')}
          />
        </div>
      )}
      {dialog === 'add' && <ServerDialog server={null} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && selected && <ServerDialog server={selected} onClose={() => setDialog(null)} />}
    </div>
  )
}
