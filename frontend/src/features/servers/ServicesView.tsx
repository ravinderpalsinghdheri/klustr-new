import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Play, RefreshCcw, RotateCw, ScrollText, Square } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api, type ServersService } from '@/lib/api'
import { useUIStore } from '@/store/ui'
import { selectGroup, serverById, useServersStore, type Server } from '@/store/servers'
import { inGroup, isReachable, listCount } from './health'
import { LogsDialog } from './LogsDialog'
import { OptionSelect } from './OptionSelect'
import { ConfirmDialog, FilterInput, ViewHeader } from './parts'
import { SERVICE_STATE } from './serviceState'
import { FilterChips, ServersTable, type Column } from './ServersTable'

type Row = { server: Server; service: ServersService }
type StateFilter = 'all' | 'running' | 'failed' | 'stopped'
type Loaded = { list: ServersService[]; error: string | null }

const REFRESH_MS = 30_000
const PAGE = 300
const VERB = { start: 'Started', stop: 'Stopped', restart: 'Restarted' } as const
type Action = keyof typeof VERB

export function ServicesView({ visible }: { visible: boolean }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const group = useServersStore(selectGroup)
  const selectedId = useServersStore((s) => s.selectedId)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [target, setTarget] = useState(selectedId ?? '')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StateFilter>('all')
  const [limit, setLimit] = useState(PAGE)
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({})
  const [loading, setLoading] = useState(0)
  const [confirm, setConfirm] = useState<(Row & { action: Action }) | null>(null)
  const [logs, setLogs] = useState<Row | null>(null)

  const chosen = serverById(servers, target)
  const scoped = servers.filter((s) => inGroup(s, group) && (target === '' || s.id === target))
  const reachableKey = scoped
    .filter((s) => isReachable(status[s.id]))
    .map((s) => s.id)
    .join()

  const read = useCallback(async (id: string) => {
    setLoading((n) => n + 1)
    try {
      const list = await api.listServerServices(id)
      setLoaded((prev) => ({ ...prev, [id]: { list, error: null } }))
    } catch (e) {
      setLoaded((prev) => ({ ...prev, [id]: { list: prev[id]?.list ?? [], error: String(e) } }))
    } finally {
      setLoading((n) => n - 1)
    }
  }, [])
  const readAll = useCallback(() => {
    for (const id of reachableKey.split(',').filter(Boolean)) void read(id)
  }, [reachableKey, read])
  useEffect(() => {
    if (!visible) return
    readAll()
    const timer = window.setInterval(readAll, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [visible, readAll])

  const act = useMutation({
    mutationFn: ({ server, service, action }: Row & { action: Action }) =>
      api.runServerServiceAction(server.id, service.name, action),
    onSuccess: (_, { server, service, action }) => toast.success(`${VERB[action]} ${service.name} on ${server.name}`),
    onError: (e, { server, service, action }) =>
      toast.error(`Could not ${action} ${service.name} on ${server.name}`, { description: String(e) }),
    onSettled: (_, __, { server }) => {
      void read(server.id)
      void useServersStore.getState().check(server.id)
    },
  })

  const all = useMemo<Row[]>(
    () =>
      servers
        .filter((s) => inGroup(s, group) && (target === '' || s.id === target))
        .flatMap((server) => (loaded[server.id]?.list ?? []).map((service) => ({ server, service }))),
    [servers, group, target, loaded],
  )
  const count = (f: StateFilter) => (f === 'all' ? all.length : all.filter((r) => r.service.state === f).length)
  const q = query.trim().toLowerCase()
  const rows = all.filter(
    ({ service }) =>
      (filter === 'all' || service.state === filter) &&
      (q === '' || service.name.toLowerCase().includes(q) || service.description.toLowerCase().includes(q)),
  )
  const errors = scoped.filter((s) => loaded[s.id]?.error)

  const columns: Column<Row>[] = [
    {
      id: 'service',
      header: 'Service',
      sort: (r) => r.service.name,
      cell: ({ service }) => (
        <div className="max-w-sm min-w-0">
          <div className="truncate font-medium" title={service.name}>{service.name}</div>
          <div className="truncate text-[11px] text-muted-foreground" title={service.description}>{service.description}</div>
        </div>
      ),
    },
    { id: 'server', header: 'Server', sort: (r) => r.server.name, cell: (r) => r.server.name },
    {
      id: 'state',
      header: 'Status',
      sort: (r) => r.service.state,
      cell: ({ service }) => (
        <span className={SERVICE_STATE[service.state]?.className}>{SERVICE_STATE[service.state]?.label ?? service.state}</span>
      ),
    },
    {
      id: 'start',
      header: 'At boot',
      sort: (r) => r.service.startMode,
      cell: (r) => <span className="text-muted-foreground">{r.service.startMode || '–'}</span>,
    },
    {
      id: 'actions',
      header: '',
      cell: (row) => {
        const running = row.service.state === 'running' || row.service.state === 'exited'
        const disabled = readOnly || act.isPending
        const icon = (label: string, node: React.ReactNode, onClick: () => void, off = disabled) => (
          <Button size="icon-xs" variant="ghost" aria-label={`${label} ${row.service.name}`} title={label} disabled={off} onClick={onClick}>
            {node}
          </Button>
        )
        return (
          <div className="flex justify-end gap-0.5">
            {!running && icon('Start', <Play />, () => act.mutate({ ...row, action: 'start' }))}
            {running && icon('Restart', <RotateCw />, () => setConfirm({ ...row, action: 'restart' }))}
            {running && icon('Stop', <Square />, () => setConfirm({ ...row, action: 'stop' }))}
            {icon('Logs', <ScrollText />, () => setLogs(row), false)}
          </div>
        )
      },
    },
  ]

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewHeader
        title="Services"
        count={loading > 0 && all.length === 0 ? 'Loading services…' : listCount(rows.length, all.length, 'service', chosen ? undefined : (group?.name ?? null)) + (chosen ? ` on ${chosen.name}` : '')}
        below={
          <FilterChips<StateFilter>
            label="Filter by state"
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: 'All', count: count('all') },
              { id: 'running', label: 'Running', count: count('running') },
              { id: 'failed', label: 'Failed', count: count('failed'), className: 'text-destructive' },
              { id: 'stopped', label: 'Stopped', count: count('stopped') },
            ]}
          />
        }
      >
        <FilterInput value={query} onChange={setQuery} placeholder="Filter services" />
        <OptionSelect
          label="Server"
          size="sm"
          className="max-w-56 text-xs text-foreground"
          options={[
            { id: '', label: 'All servers' },
            ...servers.filter((s) => inGroup(s, group)).map((s) => ({ id: s.id, label: s.name })),
          ]}
          value={chosen ? target : ''}
          onChange={setTarget}
        />
        <Button size="sm" variant="ghost" className="gap-1.5 text-xs" onClick={readAll} disabled={loading > 0}>
          <RefreshCcw className={loading > 0 ? 'size-3 animate-spin' : 'size-3'} />
          Refresh
        </Button>
      </ViewHeader>
      {errors.map((s) => (
        <p key={s.id} className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {s.name}: {loaded[s.id]?.error}
        </p>
      ))}
      <ServersTable
        label="Services"
        columns={columns}
        rows={rows.slice(0, limit)}
        rowKey={(r) => `${r.server.id}/${r.service.name}`}
        empty={loading > 0 ? 'Loading…' : reachableKey === '' ? 'No server is online.' : 'No services match.'}
      />
      {rows.length > limit && (
        <div className="border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
          Showing {limit} of {rows.length}.{' '}
          <button type="button" className="text-primary hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
            Show more
          </button>
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title={`${confirm.action === 'stop' ? 'Stop' : 'Restart'} ${confirm.service.name} on ${confirm.server.name}?`}
          action={confirm.action === 'stop' ? 'Stop' : 'Restart'}
          destructive={confirm.action === 'stop'}
          onConfirm={() => act.mutate(confirm)}
          onClose={() => setConfirm(null)}
        >
          {confirm.action === 'stop' && /^sshd?$/i.test(confirm.service.name)
            ? 'This is the SSH service. Once it stops you cannot reach this server from here, or start it again.'
            : 'Whatever depends on it is interrupted.'}
        </ConfirmDialog>
      )}
      {logs && <LogsDialog server={logs.server} service={logs.service.name} onClose={() => setLogs(null)} />}
    </div>
  )
}
