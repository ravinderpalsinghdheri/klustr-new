import { useRef } from 'react'
import { ChevronDown, ChevronRight, Eye, EyeOff, FolderSync, MoreHorizontal, Pencil, Plus, Server as ServerIcon, SquareTerminal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { centerApi } from '@/features/transfercenter/api'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useServersStore, type Server, type ServerGroup } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { countHealth, environmentLabel, GROUP_ICONS, groupNames, type ShownGroup } from './groups'
import { canOpenShell, formatReadTime, HEALTH_TEXT, serverHealth, type HealthKind } from './health'
import { StatusDot } from './parts'
import { useShownHealth } from './shownHealth'
import { needsSignIn, NO_SIGN_IN } from './signIn'
import { ServersTable, type Column } from './ServersTable'

export type GroupAction = 'add' | 'edit' | 'delete'

const KINDS: { kind: HealthKind; label: string }[] = [
  { kind: 'online', label: 'Online' },
  { kind: 'warning', label: 'Warning' },
  { kind: 'offline', label: 'Offline' },
  { kind: 'checking', label: 'not checked yet' },
]

const TINT: Record<HealthKind, string> = {
  checking: 'bg-muted',
  online: 'bg-emerald-500/10',
  warning: 'bg-amber-500/10',
  offline: 'bg-destructive/10',
}

export function GroupCard({
  group,
  members,
  shown,
  open,
  onToggle,
  onAction,
  onEditServer,
}: ShownGroup & {
  open: boolean
  onToggle: () => void
  onAction: (action: GroupAction) => void
  onEditServer: (server: Server) => void
}) {
  const status = useServersStore((s) => s.status)
  const ref = useRef<HTMLElement>(null)
  const health = countHealth(members, status)
  const Icon = GROUP_ICONS.find((i) => i.id === group.icon)?.icon ?? GROUP_ICONS[0].icon
  const total = `${members.length} server${members.length === 1 ? '' : 's'}`
  const Chevron = open ? ChevronDown : ChevronRight
  const kind = members.length === 0 ? 'checking' : (KINDS.find((k) => health[k.kind] === members.length)?.kind ?? 'warning')
  return (
    <section ref={ref} aria-label={group.name} className="shrink-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <div className="flex min-h-[73px] flex-wrap items-center gap-x-9 gap-y-3 py-4 pr-3.5 pl-5">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${group.name}`}
          onClick={onToggle}
          className="flex min-w-56 flex-1 cursor-pointer items-center gap-[18px] rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Chevron className="size-[18px] shrink-0 text-muted-foreground" />
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', TINT[kind], HEALTH_TEXT[kind])}>
            <Icon className="size-5" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-base leading-5 font-semibold">{group.name}</span>
            <span className="block truncate text-[13px] leading-5 text-muted-foreground" title={group.description || undefined}>
              {total}
              {group.environment && ` · ${environmentLabel(group.environment)}`}
            </span>
          </span>
        </button>
        {members.length > 0 && (
          <div
            className="flex w-[210px] shrink-0 flex-col gap-1.5"
            title={KINDS.filter((k) => k.kind !== 'checking' || health.checking > 0).map((k) => `${health[k.kind]} ${k.label}`).join(', ')}
          >
            <span className={cn('text-[13px] leading-5 font-medium tabular-nums', HEALTH_TEXT[kind])}>
              {health.online} of {members.length} online
            </span>
            {/* One piece for each server. */}
            <div role="img" aria-label={`${health.online} of ${members.length} online`} className="flex h-2 gap-1 overflow-hidden">
              {KINDS.flatMap((k) =>
                Array.from({ length: health[k.kind] }, (_, i) => (
                  <span key={`${k.kind}${i}`} className={cn('h-full flex-1 rounded-[3px] bg-current', HEALTH_TEXT[k.kind], k.kind === 'checking' && 'opacity-40')} />
                )),
              )}
            </div>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="lg"
            variant="outline"
            className={cn('mr-2 min-w-[85px] gap-2 px-3.5 text-[13px]', open && 'border-primary! bg-primary/20! hover:bg-primary/30!')}
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'View'} ${group.name}`}
            title={open ? 'Hide the servers of this group' : 'Show the servers of this group'}
            onClick={() => {
              onToggle()
              // A group at the lower edge would open out of sight.
              if (!open) requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'nearest' }))
            }}
          >
            {open ? <EyeOff /> : <Eye />}
            {open ? 'Hide' : 'View'}
          </Button>
          <Button size="lg" variant="outline" className="gap-2 px-3.5 text-[13px]" aria-label={`Add servers to ${group.name}`} onClick={() => onAction('add')}>
            <Plus />
            Add servers
          </Button>
          <Button size="icon-lg" variant="ghost" className="text-muted-foreground" aria-label={`Edit ${group.name}`} title="Edit group" onClick={() => onAction('edit')}>
            <Pencil />
          </Button>
          <Button size="icon-lg" variant="ghost" className="text-muted-foreground" aria-label={`Delete ${group.name}`} title="Delete group" onClick={() => onAction('delete')}>
            <Trash2 />
          </Button>
        </div>
      </div>
      {open && (
        <div className="animate-in border-t border-border duration-150 fade-in-0 motion-reduce:animate-none">
          {members.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-5 py-6">
              <p className="text-sm text-muted-foreground">No servers in this group.</p>
              <Button size="lg" variant="outline" className="gap-2 px-3.5 text-[13px]" onClick={() => onAction('add')}>
                <Plus />
                Add servers
              </Button>
            </div>
          ) : (
            <GroupServers group={group} servers={shown} onEditServer={onEditServer} />
          )}
        </div>
      )}
    </section>
  )
}

function GroupServers({ group, servers, onEditServer }: { group: ServerGroup; servers: Server[]; onEditServer: (server: Server) => void }) {
  const groups = useServersStore((s) => s.groups)
  const columns: Column<Server>[] = [
    {
      id: 'name',
      header: 'Server',
      className: 'w-[42%]',
      cell: (s) => {
        const others = groupNames(groups.filter((g) => g.id !== group.id), s.id)
        return (
          <div className="flex min-w-36 items-center gap-3" title={`${s.host}${others ? ` · also in ${others}` : ''}`}>
            <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="font-mono text-[13px] break-all">{s.name}</span>
          </div>
        )
      },
    },
    { id: 'status', header: 'Status', cell: (s) => <Status server={s} /> },
    {
      id: 'connect',
      header: 'Connect',
      className: 'text-right',
      cell: (s) => (
        <div className="flex items-center justify-end gap-3">
          <Connect server={s} />
          <MoreActions server={s} group={group} onEdit={() => onEditServer(s)} />
        </div>
      ),
    },
  ]
  return <ServersTable card label={`Servers in ${group.name}`} columns={columns} rows={servers} rowKey={(s) => s.id} empty="No server matches." />
}

// The state and the last time a check succeeded are apart: an old reading is
// not the same as a server that is away.
function Status({ server }: { server: Server }) {
  const status = useServersStore((s) => s.status[server.id])
  const lastRead = useServersStore((s) => s.lastRead[server.id])
  const health = useShownHealth(status)
  const reason = needsSignIn(server) ? NO_SIGN_IN : health.detail
  const last = lastRead || status?.lastConnectedAt
  const checked = last ? `Last successful check ${formatReadTime(last)}` : 'No successful check yet'
  return (
    <span
      className={cn('flex w-fit items-center gap-2.5 text-[13px] whitespace-nowrap', HEALTH_TEXT[health.kind])}
      title={reason ? `${reason}\n${checked}` : checked}
    >
      <StatusDot />
      {health.label}
    </span>
  )
}

function Connect({ server }: { server: Server }) {
  const status = useServersStore((s) => s.status[server.id])
  const session = useServersStore((s) => s.sessions.filter((x) => x.serverId === server.id && x.state !== 'disconnected').at(-1)?.id)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const unset = needsSignIn(server)
  const shell = !!session || (canOpenShell(status) && !readOnly && !unset)
  return (
    <>
      <Button
        size="default"
        variant="ghost"
        className="gap-2 text-[13px] font-normal text-muted-foreground"
        aria-label={`Shell on ${server.name}`}
        disabled={!shell}
        title={
          session
            ? 'Show the open shell'
            : readOnly
              ? 'Off in read-only mode: a shell can change anything'
              : unset
                ? NO_SIGN_IN
                : shell
                  ? 'Open a shell'
                  : 'The server is not connected'
        }
        onClick={() => {
          const { setActiveSession, openSession } = useServersStore.getState()
          if (session) setActiveSession(session)
          else openSession(server.id)
        }}
      >
        <SquareTerminal />
        Shell
      </Button>
      <Button
        size="default"
        variant="ghost"
        className="gap-2 text-[13px] font-normal text-muted-foreground"
        aria-label={`SFTP on ${server.name}`}
        disabled={unset}
        title={unset ? NO_SIGN_IN : 'Open in the Dedicated FTP/SFTP window'}
        onClick={() =>
          centerApi.openServer(server.id).catch((e) => toast.error('Dedicated FTP/SFTP did not open', { description: String(e) }))
        }
      >
        <FolderSync />
        SFTP
      </Button>
    </>
  )
}

async function copy(what: string, value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success(`Copied "${value}"`)
  } catch (e) {
    toast.error(`${what} was not copied`, { description: String(e) })
  }
}

// Asks once. A server the user disconnected is not signed in to again.
async function checkNow(server: Server) {
  const { check, status } = useServersStore.getState()
  await check(server.id, status[server.id]?.state !== 'disconnected')
  const { kind, label, detail } = serverHealth(useServersStore.getState().status[server.id])
  const tell = kind === 'online' ? toast.success : kind === 'warning' ? toast.warning : toast.error
  tell(`${server.name}: ${label}`, { description: detail || undefined })
}

const changeGroups = (change: Promise<unknown>, done: string, failed: string) =>
  change
    .then(useServersStore.getState().loadGroups)
    .then(() => toast.success(done, { description: 'It stays in All servers.' }))
    .catch((e) => toast.error(failed, { description: String(e) }))

function MoreActions({ server, group, onEdit }: { server: Server; group: ServerGroup; onEdit: () => void }) {
  const groups = useServersStore((s) => s.groups)
  const others = groups.filter((g) => g.id !== group.id)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="text-muted-foreground" aria-label={`More actions for ${server.name}`} title="More actions">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuItem
          onSelect={() => {
            const { select, setView } = useServersStore.getState()
            select(server.id)
            setView('all')
          }}
        >
          View Server Details
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onEdit}>Edit Server</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void checkNow(server)}>Connectivity Check</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copy('The IP address', server.host)}>Copy IP Address</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy('The SSH port', String(server.port))}>Copy SSH Port</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={others.length === 0}>Move to Group</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 max-w-64 overflow-y-auto">
            {others.map((g) => (
              <DropdownMenuItem
                key={g.id}
                disabled={g.serverIds.includes(server.id)}
                title={g.serverIds.includes(server.id) ? 'It is in this group already' : undefined}
                onSelect={() =>
                  void changeGroups(
                    api.moveServerToGroup(server.id, group.id, g.id),
                    `${server.name} moved to ${g.name}`,
                    `Could not move ${server.name}`,
                  )
                }
              >
                <span className="truncate">{g.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem
          onSelect={() =>
            void changeGroups(
              api.removeServerFromGroup(group.id, server.id),
              `${server.name} removed from ${group.name}`,
              `Could not remove ${server.name} from ${group.name}`,
            )
          }
        >
          Remove from Group
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
