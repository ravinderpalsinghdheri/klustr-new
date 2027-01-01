import { useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ColumnControls } from '@/features/_shared/ColumnControls'
import { detailLayout } from '@/features/_shared/detailLayout'
import { DetailResizeHandle } from '@/features/_shared/DetailResizeHandle'
import { useElementWidth } from '@/features/_shared/useElementWidth'
import { isEditableTarget, isOverlayOpen } from '@/lib/dom'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { countHealth, environmentLabel, groupNames, groupsOf } from './groups'
import { isReachable, listCount, matchesFilter, matchesQuery, shownReading, type StatusFilter } from './health'
import { FilterInput, StatusFilters } from './parts'
import { RefreshControls } from './RefreshControls'
import { ServerDetailPanel } from './ServerDetailPanel'
import { ServerOverview } from './ServerOverview'
import { ServerDialog } from './ServerDialog'
import type { Row } from './serverCells'
import { useServerColumns } from './serverColumns'
import { ServersTable } from './ServersTable'

// Beside the open details, a narrower list keeps to these columns, as the resource lists do.
const NARROW = 720
const COMPACT = ['name', 'cpu', 'memory']

// Pixels a press may move and still be a click.
const DRAG = 5

// What a click in the list area can land on without meaning "close the details".
const OCCUPIED = 'button, a, input, select, textarea, label, section:not([aria-label="Server list"]), thead, tr[aria-selected]'

export function AllServersView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const groups = useServersStore((s) => s.groups)
  const selectedId = useServersStore((s) => s.selectedId)
  const lastGood = useServersStore((s) => s.lastGood)
  const lastRead = useServersStore((s) => s.lastRead)
  const loaded = useServersStore((s) => s.loaded)
  const loadError = useServersStore((s) => s.loadError)
  const select = useServersStore((s) => s.select)
  const { columns, table, reset } = useServerColumns()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [dialog, setDialog] = useState<'add' | 'edit' | null>(null)

  const rows = useMemo<Row[]>(
    () =>
      servers.map((server) => ({
        server,
        status: status[server.id],
        ...shownReading(status[server.id], lastGood[server.id]),
        lastRead: lastRead[server.id],
        updates: updates[server.id],
        group: groupNames(groups, server.id),
        environment: groupsOf(groups, server.id).map((g) => environmentLabel(g.environment)).join(', '),
      })),
    [servers, groups, status, lastGood, lastRead, updates],
  )
  const visible = rows.filter(
    (r) => matchesFilter(filter, r.status) && matchesQuery(r.server, query, r.group, r.environment, r.reading?.os ?? ''),
  )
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

  // Where a press began, if on empty space. A drag, as out of the filter or just beside the divider, also ends in a click.
  const pressed = useRef<{ target: EventTarget; x: number; y: number } | null>(null)
  const isEmptySpace = (list: Element, target: EventTarget) =>
    target instanceof Element && list.contains(target) && !target.closest(OCCUPIED)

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
      <div
        className={covered ? 'hidden' : '@container flex min-w-0 flex-1 flex-col overflow-y-auto'}
        // On capture, while a menu that this press dismisses is still open.
        onPointerDownCapture={(e) => {
          const empty = isEmptySpace(e.currentTarget, e.target) && !isOverlayOpen()
          pressed.current = empty ? { target: e.target, x: e.clientX, y: e.clientY } : null
        }}
        onClick={(e) => {
          const from = pressed.current
          if (!selected || from?.target !== e.target) return
          if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG) select(null)
        }}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 px-8 pt-7 @max-xl:px-4 @max-xl:pt-4">
          <div className="mr-auto min-w-0">
            <h1 className="text-[26px] leading-8 font-semibold tracking-tight">Dashboard</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {servers.filter((s) => isReachable(status[s.id])).length} of {listCount(servers.length, servers.length, 'server')} reachable
            </p>
          </div>
          {servers.length > 0 && <RefreshControls serverIds={servers.map((s) => s.id)} />}
          <Button size="lg" className="gap-2 px-4 text-[13px]" onClick={() => setDialog('add')}>
            <Plus />
            Add Server
          </Button>
        </header>
        {servers.length === 0 ? (
          <div className="m-auto flex flex-col items-center gap-2 p-6 text-center">
            <p className="text-sm font-medium">{loaded ? (loadError ? 'The server list could not be read.' : 'No servers yet.') : 'Loading…'}</p>
            {loaded && <p className="max-w-md text-xs text-muted-foreground">{loadError ?? 'Add a server to see its CPU, RAM, disks and updates here.'}</p>}
          </div>
        ) : (
          <div className="flex flex-col gap-5 px-8 pt-5 pb-6 @max-xl:px-4">
            <ServerOverview rows={rows} />
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
              <StatusFilters value={filter} onChange={setFilter} counts={{ ...countHealth(servers, status), all: servers.length }} />
              <div className="ml-auto flex min-w-0 items-center gap-2">
                <FilterInput value={query} onChange={setQuery} placeholder="Search name, IP, tag or OS" large className="w-72" />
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
              </div>
            </div>
            {/* The page scrolls as a whole, so there is no second scroll bar in it. */}
            <section aria-label="Server list" className="shrink-0">
              <div className="overflow-hidden rounded-xl border border-border bg-card/40">
                <ServersTable
                  card
                  label="Servers"
                  columns={compact ? columns.filter((c) => COMPACT.includes(c.id)) : columns}
                  rows={visible}
                  rowKey={(r) => r.server.id}
                  selectedKey={selectedId}
                  onRowClick={(r) => select(r.server.id === selectedId ? null : r.server.id)}
                  empty="No servers match."
                />
              </div>
            </section>
          </div>
        )}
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
