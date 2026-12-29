import { useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useServersStore, type Server, type ServerGroup } from '@/store/servers'
import { GroupCard, type GroupAction } from './GroupCard'
import { AddServersDialog, GroupDialog } from './GroupDialogs'
import { countHealth, groupsOf, shownGroups } from './groups'
import { HEALTH_TEXT, listCount, type StatusFilter } from './health'
import { ConfirmDialog, FilterInput, StatusDot } from './parts'
import { RefreshControls } from './RefreshControls'
import { ServerDialog } from './ServerDialog'

type OpenDialog = { kind: 'create' } | { kind: GroupAction; group: ServerGroup } | { kind: 'server'; server: Server } | null

const CLOSED = 'klustr.groups.closed'

function readClosed(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CLOSED) ?? '[]')
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])

// Shows what the server monitor read. Nothing here checks a server on its own.
export function GroupsView() {
  const groups = useServersStore((s) => s.groups)
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const loaded = useServersStore((s) => s.loaded)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [closed, setClosed] = useState(readClosed)
  // Closed by hand among the groups that a search or filter opened.
  const [folded, setFolded] = useState<string[]>([])
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const close = () => setDialog(null)

  // A server in several groups counts once.
  const grouped = servers.filter((s) => groupsOf(groups, s.id).length > 0)
  const health = countHealth(grouped, status)
  const shown = shownGroups(groups, servers, status, query, filter)

  const toggle = (id: string, narrowed: boolean) => {
    if (narrowed) return setFolded(toggled(folded, id))
    const next = toggled(closed, id)
    setClosed(next)
    localStorage.setItem(CLOSED, JSON.stringify(next.filter((known) => groups.some((g) => g.id === known))))
  }

  return (
    <div className="@container flex min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-8 pt-7 @max-xl:px-4 @max-xl:pt-4">
        <div className="mr-auto min-w-0">
          <h1 className="text-[26px] leading-8 font-semibold tracking-tight">Server Groups</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {health.online} of {listCount(grouped.length, grouped.length, 'server')} online across {listCount(groups.length, groups.length, 'group')}
          </p>
        </div>
        {groups.length > 0 && <RefreshControls compact serverIds={servers.map((s) => s.id)} />}
        <Button size="lg" className="gap-2 px-4 text-[13px]" onClick={() => setDialog({ kind: 'create' })}>
          <Plus />
          Create Group
        </Button>
      </header>
      {groups.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-8 pt-5 @max-xl:px-4">
          <StatusFilters
            value={filter}
            onChange={(next) => {
              setFilter(next)
              setFolded([])
            }}
            counts={{ ...health, all: grouped.length }}
          />
          <FilterInput
            value={query}
            onChange={(next) => {
              setQuery(next)
              setFolded([])
            }}
            placeholder="Search groups"
            large
          />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-8 pt-5 pb-6 @max-xl:px-4">
        {shown.map((row) => {
          const { group, narrowed } = row
          const open = narrowed ? !folded.includes(group.id) : !closed.includes(group.id)
          return (
            <GroupCard
              key={group.id}
              {...row}
              open={open}
              onToggle={() => toggle(group.id, narrowed)}
              onAction={(kind) => setDialog({ kind, group })}
              onEditServer={(server) => setDialog({ kind: 'server', server })}
            />
          )
        })}
        {groups.length === 0 && loaded && (
          <div className="m-auto flex flex-col items-center gap-2 p-6 text-center">
            <p className="text-sm font-medium">No server groups created yet.</p>
            <p className="text-xs text-muted-foreground">Organize your servers into groups to manage environments more efficiently.</p>
            <Button size="sm" className="mt-1" onClick={() => setDialog({ kind: 'create' })}>
              <Plus />
              Create Group
            </Button>
          </div>
        )}
        {groups.length > 0 && shown.length === 0 && (
          <p className="m-auto p-6 text-sm text-muted-foreground">No group or server matches.</p>
        )}
      </div>
      {dialog?.kind === 'create' && <GroupDialog group={null} onClose={close} />}
      {dialog?.kind === 'edit' && <GroupDialog group={dialog.group} onClose={close} />}
      {dialog?.kind === 'add' && <AddServersDialog group={dialog.group} onClose={close} />}
      {dialog?.kind === 'server' && <ServerDialog server={dialog.server} onClose={close} />}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${dialog.group.name}?`}
          action="Delete group"
          destructive
          onConfirm={() =>
            api
              .removeServerGroup(dialog.group.id)
              .then(useServersStore.getState().loadGroups)
              .catch((e) => toast.error(`Could not delete ${dialog.group.name}`, { description: String(e) }))
          }
          onClose={close}
        >
          Are you sure you want to delete this group? All servers assigned to this group will remain in your Server List. Only the
          group and its assignments will be removed.
        </ConfirmDialog>
      )}
    </div>
  )
}

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'online', label: 'Online' },
  { id: 'warning', label: 'Warning' },
  { id: 'offline', label: 'Offline' },
] as const

function StatusFilters({
  value,
  counts,
  onChange,
}: {
  value: StatusFilter
  counts: Record<(typeof FILTERS)[number]['id'], number>
  onChange: (value: StatusFilter) => void
}) {
  return (
    <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1">
      {FILTERS.map(({ id, label }) => (
        <Button
          key={id}
          size="lg"
          variant="ghost"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={cn('gap-2 px-3.5 text-muted-foreground', value === id && 'border-input bg-secondary text-foreground hover:bg-secondary dark:hover:bg-secondary')}
        >
          {id !== 'all' && <StatusDot className={cn('size-[7px]', HEALTH_TEXT[id])} />}
          {label} <span className="font-normal text-muted-foreground tabular-nums">{counts[id]}</span>
        </Button>
      ))}
    </div>
  )
}
