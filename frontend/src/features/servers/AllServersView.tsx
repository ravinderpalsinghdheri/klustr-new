import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ColumnControls } from '@/features/_shared/ColumnControls'
import { detailLayout } from '@/features/_shared/detailLayout'
import { DetailResizeHandle } from '@/features/_shared/DetailResizeHandle'
import { useElementWidth } from '@/features/_shared/useElementWidth'
import { isEditableTarget, isOverlayOpen } from '@/lib/dom'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { HEALTH_TEXT, inGroup, listCount, matchesFilter, matchesQuery, type StatusFilter } from './health'
import { FilterInput, ViewHeader } from './parts'
import { ServerDetailPanel } from './ServerDetailPanel'
import { RefreshControls } from './RefreshControls'
import { ServerDialog } from './ServerDialog'
import type { Row } from './serverCells'
import { useServerColumns } from './serverColumns'
import { FilterChips, ServersTable } from './ServersTable'

// Beside the open details, a narrower list keeps to these columns, as the resource lists do.
const NARROW = 720
const COMPACT = ['name', 'status', 'actions']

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
      <div className={covered ? 'hidden' : '@container flex min-w-0 flex-1 flex-col'}>
        <ViewHeader
          title="Servers"
          narrow={narrow}
          count={loaded ? listCount(visible.length, rows.length, 'server', group) : 'Loading servers…'}
          below={
            <>
              <FilterChips<StatusFilter>
                label="Filter by status"
                value={filter}
                onChange={setFilter}
                options={[
                  { id: 'all', label: 'All', count: count('all') },
                  { id: 'online', label: 'Online', count: count('online') },
                  { id: 'warning', label: 'Warning', count: count('warning'), className: HEALTH_TEXT.warning },
                  { id: 'offline', label: 'Offline', count: count('offline'), className: HEALTH_TEXT.offline },
                  { id: 'updates', label: 'Needs updates', count: count('updates') },
                ]}
              />
              <RefreshControls serverIds={rows.map((r) => r.server.id)} />
            </>
          }
        >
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
        </ViewHeader>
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
