import { useMemo } from 'react'
import { functionalUpdate, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table'
import { formatTimestamp } from '@/lib/time'
import { useTablePrefs } from '@/store/tablePrefs'
import { UNGROUPED } from './groups'
import {
  CPU_WARN,
  DISK_WARN,
  MEMORY_WARN,
  cpuWarning,
  diskWarning,
  formatBytes,
  formatUptime,
  fullestDisk,
  memoryWarning,
  updateCount,
} from './health'
import { formatCores, resourceTotals } from './overview'
import { ServerCell, Text, UpdatesCell, UsageCell, type Row } from './serverCells'
import type { Column } from './ServersTable'

const totalsOf = (r: Row) => resourceTotals([r.status])

// In their default order.
const COLUMNS: Column<Row>[] = [
  { id: 'name', header: 'Server', sort: (r) => r.server.name, cell: (r) => <ServerCell {...r} showAddress /> },
  {
    id: 'cpu',
    header: 'CPU',
    sort: (r) => totalsOf(r).cpu?.percent ?? -1,
    cell: (r) => {
      const { cpu } = totalsOf(r)
      const warning = r.status && r.status.cpuPercent >= CPU_WARN ? cpuWarning(r.status) : undefined
      return <UsageCell total={cpu} format={formatCores} unit={cpu?.total === 1 ? ' core' : ' cores'} warning={warning} />
    },
  },
  {
    id: 'memory',
    header: 'RAM',
    sort: (r) => totalsOf(r).memory?.percent ?? -1,
    cell: (r) => {
      const warning = r.status && r.status.memPercent >= MEMORY_WARN ? memoryWarning(r.status) : undefined
      return <UsageCell total={totalsOf(r).memory} format={formatBytes} warning={warning} />
    },
  },
  {
    id: 'disk',
    header: 'Disk',
    sort: (r) => totalsOf(r).disk?.percent ?? -1,
    // All disks together; one that is nearly full still marks it.
    cell: (r) => {
      const fullest = fullestDisk(r.status)
      const warning = fullest && fullest.percent >= DISK_WARN ? diskWarning(fullest) : undefined
      return <UsageCell total={totalsOf(r).disk} format={formatBytes} warning={warning} />
    },
  },
  {
    id: 'group',
    header: 'Group',
    sort: (r) => r.group,
    cell: (r) => (r.group ? <Text value={r.group} /> : <span className="text-muted-foreground">{UNGROUPED}</span>),
  },
  {
    id: 'address',
    header: 'IP Address',
    sort: (r) => r.server.host,
    cell: ({ server }) => <span className="font-mono text-xs">{server.host}</span>,
  },
  { id: 'role', header: 'Role', sort: (r) => r.server.role, cell: (r) => <Text value={r.server.role} /> },
  { id: 'updates', header: 'Updates', sort: (r) => updateCount(r.updates), cell: (r) => <UpdatesCell {...r} /> },
  {
    id: 'os',
    header: 'OS',
    sort: (r) => r.status?.os ?? '',
    cell: (r) => <span className="whitespace-nowrap text-muted-foreground">{r.status?.os || '–'}</span>,
  },
  {
    id: 'uptime',
    header: 'Uptime',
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
  { id: 'tags', header: 'Tags', sort: (r) => r.server.tags.join(', '), cell: (r) => <Text value={r.server.tags.join(', ')} /> },
]

// Not a Kubernetes kind, so it cannot clash with one in the shared store.
export const PREFS_KEY = 'server-manager/resources'
const HIDDEN_BY_DEFAULT = ['address', 'role', 'updates', 'os', 'uptime', 'connected', 'tags']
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
  const columns = useMemo(
    () =>
      columnOrder
        .filter((id) => columnVisibility[id])
        .flatMap((id) => COLUMNS.filter((c) => c.id === id))
        .map((c) =>
          c.id === 'name'
            ? {
                ...c,
                cell: (r: Row) => <ServerCell {...r} showAddress={!columnVisibility.address} />,
              }
            : c,
        ),
    [columnOrder, columnVisibility],
  )
  return { columns, table, reset: () => reset(PREFS_KEY) }
}
