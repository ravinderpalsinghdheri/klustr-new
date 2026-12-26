import { useMemo } from 'react'
import { functionalUpdate, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table'
import { formatTimestamp } from '@/lib/time'
import { useTablePrefs } from '@/store/tablePrefs'
import { ConnectionButton } from './ConnectionButton'
import { CPU_WARN, DISK_WARN, MEMORY_WARN, formatUptime, fullestDisk, serverHealth, updateCount } from './health'
import { HealthLabel } from './parts'
import { Percent, Text, UpdatesCell, type Row } from './serverCells'
import type { Column } from './ServersTable'

const HEALTH_ORDER = { offline: 0, warning: 1, checking: 2, online: 3 }

// In their default order.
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
    id: 'address',
    header: 'IP Address',
    sort: (r) => r.server.host,
    cell: ({ server }) => <span className="font-mono text-xs">{server.host}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    sort: (r) => HEALTH_ORDER[serverHealth(r.status).kind],
    cell: (r) => <HealthLabel status={r.status} />,
  },
  { id: 'role', header: 'Role', sort: (r) => r.server.role, cell: (r) => <Text value={r.server.role} /> },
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
    cell: (r) => <span className="whitespace-nowrap text-muted-foreground">{r.status?.os || '–'}</span>,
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
  {
    id: 'connected',
    header: 'Last Connected',
    sort: (r) => r.status?.lastConnectedAt ?? '',
    cell: ({ status }) => (
      <span className="whitespace-nowrap text-muted-foreground">
        {!status ? '–' : status.lastConnectedAt ? formatTimestamp(status.lastConnectedAt) : 'Never'}
      </span>
    ),
  },
  { id: 'group', header: 'Group', sort: (r) => r.server.group, cell: (r) => <Text value={r.server.group} /> },
  { id: 'tags', header: 'Tags', sort: (r) => r.server.tags.join(', '), cell: (r) => <Text value={r.server.tags.join(', ')} /> },
]

// Always last, and not a column to choose.
const ACTIONS: Column<Row> = { id: 'actions', header: 'Actions', className: 'text-right', cell: (r) => <ConnectionButton server={r.server} inTable /> }

// Not a Kubernetes kind, so it cannot clash with one in the shared store.
export const PREFS_KEY = 'server-manager/servers'
const HIDDEN_BY_DEFAULT = ['address', 'connected', 'group', 'tags']
const IDS = COLUMNS.map((c) => c.id)
const DEFS: ColumnDef<Row>[] = COLUMNS.map((c) => ({ id: c.id, header: c.header }))
const NO_ROWS: Row[] = []

// The columns to show, and a table that holds only their order and visibility:
// it is what the Columns menu of the resource lists works on.
export function useServerColumns() {
  const prefs = useTablePrefs((s) => s.byKind[PREFS_KEY])
  const { setOrder, setHidden, reset } = useTablePrefs.getState()
  const hidden = prefs?.hidden ?? HIDDEN_BY_DEFAULT
  const columnOrder = useMemo(() => {
    const saved = [...new Set(prefs?.order ?? [])].filter((id) => IDS.includes(id))
    return [...saved, ...IDS.filter((id) => !saved.includes(id))]
  }, [prefs?.order])
  const columnVisibility = useMemo(() => Object.fromEntries(IDS.map((id) => [id, !hidden.includes(id)])), [hidden])
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: NO_ROWS,
    columns: DEFS,
    state: { columnOrder, columnVisibility },
    getCoreRowModel: getCoreRowModel(),
    onColumnOrderChange: (updater) => {
      // The store starts a new entry with nothing hidden.
      setHidden(PREFS_KEY, hidden)
      setOrder(PREFS_KEY, functionalUpdate(updater, columnOrder))
    },
    onColumnVisibilityChange: (updater) => {
      const next = functionalUpdate(updater, columnVisibility)
      setHidden(PREFS_KEY, IDS.filter((id) => next[id] === false))
    },
  })
  const customized = prefs !== undefined
  const columns = useMemo(() => {
    const chosen = columnOrder.flatMap((id) => (columnVisibility[id] ? COLUMNS.filter((c) => c.id === id) : []))
    return [
      ...chosen.map((c) => {
        // A chosen column stays when space runs out; the table scrolls instead.
        const column = customized ? { ...c, className: undefined } : c
        return c.id === 'name' && columnVisibility.address
          ? { ...column, cell: ({ server }: Row) => <span className="font-medium">{server.name}</span> }
          : column
      }),
      ACTIONS,
    ]
  }, [columnOrder, columnVisibility, customized])
  return { columns, table, reset: () => reset(PREFS_KEY) }
}
