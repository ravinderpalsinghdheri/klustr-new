import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useServersStore, type Server, type ServerStatus, type UpdatesState } from '@/store/servers'
import {
  CPU_WARN,
  DISK_WARN,
  MEMORY_WARN,
  formatUptime,
  fullestDisk,
  inGroup,
  matchesFilter,
  matchesQuery,
  percentLabel,
  serverHealth,
  updateCount,
  type StatusFilter,
} from './health'
import { FilterInput, HealthLabel, ViewHeader } from './parts'
import { ServerDetailPanel } from './ServerDetailPanel'
import { ConnectionButton } from './ConnectionButton'
import { RefreshControls } from './RefreshControls'
import { ServerDialog } from './ServerDialog'
import { FilterChips, ServersTable, type Column } from './ServersTable'

type Row = { server: Server; status: ServerStatus | undefined; updates: UpdatesState | undefined }

function Percent({ value, warnAt }: { value: number | undefined; warnAt: number }) {
  return (
    <span
      className={
        value !== undefined && value >= warnAt
          ? 'font-semibold tabular-nums text-amber-600 dark:text-amber-400'
          : 'tabular-nums'
      }
    >
      {percentLabel(value)}
    </span>
  )
}

function UpdatesCell({ status, updates }: Row) {
  const count = updateCount(updates)
  if (count > 0) return <span className="tabular-nums">{count}</span>
  if (updates?.data?.manager) return <span className="text-muted-foreground">Current</span>
  return (
    <span className="text-muted-foreground">
      {status?.state === 'online' && !updates?.data && !updates?.error ? 'Checking…' : 'Unknown'}
    </span>
  )
}

const HEALTH_ORDER = { offline: 0, warning: 1, checking: 2, online: 3 }

const COLUMNS: Column<Row>[] = [
  {
    id: 'name',
    header: 'Name',
    sort: (r) => r.server.name,
    cell: ({ server }) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{server.name}</div>
        <div className="truncate font-mono text-[11px] text-muted-foreground">{server.host}</div>
      </div>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    sort: (r) => HEALTH_ORDER[serverHealth(r.status).kind],
    cell: (r) => <HealthLabel status={r.status} />,
  },
  { id: 'role', header: 'Role', sort: (r) => r.server.role, cell: (r) => r.server.role || '–' },
  {
    id: 'cpu',
    header: 'CPU',
    sort: (r) => r.status?.cpuPercent ?? -1,
    cell: (r) => <Percent value={r.status?.cpuPercent} warnAt={CPU_WARN} />,
  },
  {
    id: 'memory',
    header: 'Memory',
    sort: (r) => r.status?.memPercent ?? -1,
    cell: (r) => <Percent value={r.status?.memPercent} warnAt={MEMORY_WARN} />,
  },
  {
    id: 'disk',
    header: 'Disk',
    sort: (r) => fullestDisk(r.status)?.percent ?? -1,
    cell: (r) => <Percent value={fullestDisk(r.status)?.percent} warnAt={DISK_WARN} />,
  },
  { id: 'updates', header: 'Updates', sort: (r) => updateCount(r.updates), cell: (r) => <UpdatesCell {...r} /> },
  {
    id: 'os',
    header: 'OS',
    className: '@max-5xl:hidden',
    sort: (r) => r.status?.os ?? '',
    cell: (r) => <span className="text-muted-foreground">{r.status?.os || '–'}</span>,
  },
  {
    id: 'uptime',
    header: 'Uptime',
    className: '@max-5xl:hidden',
    sort: (r) => r.status?.uptimeSeconds ?? 0,
    cell: (r) => (
      <span className="whitespace-nowrap text-muted-foreground">
        {r.status?.uptimeSeconds ? formatUptime(r.status.uptimeSeconds) : '–'}
      </span>
    ),
  },
  { id: 'actions', header: 'Actions', className: 'text-right', cell: (r) => <ConnectionButton server={r.server} inTable /> },
]

export function AllServersView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const group = useServersStore((s) => s.group)
  const selectedId = useServersStore((s) => s.selectedId)
  const loaded = useServersStore((s) => s.loaded)
  const select = useServersStore((s) => s.select)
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
          <Button size="sm" onClick={() => setDialog('add')}>
            <Plus />
            Add server
          </Button>
        </ViewHeader>
        <ServersTable
          label="Servers"
          columns={COLUMNS}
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
