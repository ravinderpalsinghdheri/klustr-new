import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatTimestamp } from '@/lib/time'
import { serverById, useServersStore, type SSHSession } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { canOpenShell } from './health'
import { ViewHeader } from './parts'
import { ServersTable, type Column } from './ServersTable'

export function SessionsView() {
  const servers = useServersStore((s) => s.servers)
  const sessions = useServersStore((s) => s.sessions)
  const { setActiveSession, closeSession } = useServersStore.getState()
  const columns: Column<SSHSession>[] = [
    {
      id: 'server',
      header: 'Server',
      sort: (r) => serverById(servers, r.serverId)?.name ?? '',
      cell: (r) => <span className="font-medium">{serverById(servers, r.serverId)?.name}</span>,
    },
    {
      id: 'address',
      header: 'Signed in as',
      cell: (r) => {
        const s = serverById(servers, r.serverId)
        return <span className="font-mono text-xs">{s && `${s.user}@${s.host}`}</span>
      },
    },
    {
      id: 'state',
      header: 'Status',
      cell: (r) =>
        r.closed ? (
          <span className="text-muted-foreground">Ended</span>
        ) : (
          <span className="text-emerald-600 dark:text-emerald-400">Open</span>
        ),
    },
    { id: 'started', header: 'Started', sort: (r) => r.startedAt, cell: (r) => formatTimestamp(r.startedAt) },
    {
      id: 'actions',
      header: '',
      cell: (r) => (
        <div className="flex justify-end gap-1.5">
          <Button size="xs" variant="outline" onClick={() => setActiveSession(r.id)}>
            Show
          </Button>
          <Button size="xs" variant="outline" onClick={() => closeSession(r.id)}>
            Close
          </Button>
        </div>
      ),
    },
  ]
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewHeader title="SSH sessions">
        <NewSessionMenu />
      </ViewHeader>
      <ServersTable label="SSH sessions" columns={columns} rows={sessions} rowKey={(r) => r.id} empty="No sessions open." />
    </div>
  )
}

export function NewSessionMenu({ compact }: { compact?: boolean }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const openSession = useServersStore((s) => s.openSession)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const reachable = servers.filter((s) => canOpenShell(status[s.id]))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size={compact ? 'icon-xs' : 'sm'}
          variant={compact ? 'ghost' : 'default'}
          className={compact ? 'ml-1 shrink-0' : undefined}
          aria-label="New session"
          title={readOnly ? 'Off in read-only mode: a shell can change anything' : 'New session'}
          disabled={reachable.length === 0 || readOnly}
        >
          <Plus />
          {!compact && 'New session'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-auto">
        {reachable.map((s) => (
          <DropdownMenuItem key={s.id} onSelect={() => openSession(s.id)}>
            {s.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
