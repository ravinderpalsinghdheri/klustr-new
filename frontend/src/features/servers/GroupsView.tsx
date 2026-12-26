import { useState, type ReactNode } from 'react'
import { ArrowLeft, Eye, FolderMinus, Pencil, Plus, ServerCog, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useServersStore, type Server, type ServerGroup } from '@/store/servers'
import { AddServersDialog, GroupDialog } from './GroupDialogs'
import { countHealth, groupNames, groupsOf, membersOf } from './groups'
import { HEALTH_TEXT, listCount, type HealthKind } from './health'
import { ConfirmDialog, ViewHeader } from './parts'
import { ServerCell, Text } from './serverCells'
import { ServersTable, type Column } from './ServersTable'

type GroupRow = { group: ServerGroup; total: number; health: Record<HealthKind, number> }
type OpenDialog = { kind: 'create' } | { kind: 'add' | 'edit' | 'delete'; group: ServerGroup } | null

function Count({ value, kind }: { value: number; kind?: HealthKind }) {
  return <span className={cn('tabular-nums', value === 0 ? 'text-muted-foreground' : kind && HEALTH_TEXT[kind])}>{value}</span>
}

export function GroupsView() {
  const groups = useServersStore((s) => s.groups)
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const [openId, setOpenId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const close = () => setDialog(null)

  const rows: GroupRow[] = groups.map((group) => {
    const members = membersOf(group, servers)
    return { group, total: members.length, health: countHealth(members, status) }
  })
  const open = rows.find((r) => r.group.id === openId)
  const ungrouped = servers.filter((s) => groupsOf(groups, s.id).length === 0).length

  const actions = (group: ServerGroup, view: boolean) => (
    // A click on a button is not one on its row.
    <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
      {view && (
        <Button size="xs" variant="outline" aria-label={`View ${group.name}`} onClick={() => setOpenId(group.id)}>
          <Eye />
          View
        </Button>
      )}
      <Button size="xs" variant="outline" aria-label={`Add servers to ${group.name}`} onClick={() => setDialog({ kind: 'add', group })}>
        <Plus />
        Add servers
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label={`Edit ${group.name}`} title="Edit group" onClick={() => setDialog({ kind: 'edit', group })}>
        <Pencil />
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label={`Delete ${group.name}`} title="Delete group" onClick={() => setDialog({ kind: 'delete', group })}>
        <Trash2 />
      </Button>
    </div>
  )

  const columns: Column<GroupRow>[] = [
    {
      id: 'name',
      header: 'Group',
      sort: (r) => r.group.name,
      cell: ({ group }) => (
        <div className="max-w-80 min-w-32">
          <div className="truncate font-medium">{group.name}</div>
          {group.description && (
            <div className="truncate text-[11px] text-muted-foreground" title={group.description}>
              {group.description}
            </div>
          )}
        </div>
      ),
    },
    { id: 'total', header: 'Total Servers', sort: (r) => r.total, cell: (r) => <Count value={r.total} /> },
    { id: 'online', header: 'Online', sort: (r) => r.health.online, cell: (r) => <Count value={r.health.online} kind="online" /> },
    { id: 'warning', header: 'Warning', sort: (r) => r.health.warning, cell: (r) => <Count value={r.health.warning} kind="warning" /> },
    { id: 'offline', header: 'Offline', sort: (r) => r.health.offline, cell: (r) => <Count value={r.health.offline} kind="offline" /> },
    { id: 'actions', header: '', cell: (r) => actions(r.group, true) },
  ]

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {open ? (
        <GroupMembers row={open} actions={actions(open.group, false)} onBack={() => setOpenId(null)} />
      ) : (
        <>
          <ViewHeader
            title="Server Groups"
            count={listCount(groups.length, groups.length, 'group') + (ungrouped > 0 ? `, ${listCount(ungrouped, ungrouped, 'ungrouped server')}` : '')}
          >
            <Button size="sm" onClick={() => setDialog({ kind: 'create' })}>
              <Plus />
              Create Group
            </Button>
          </ViewHeader>
          <ServersTable
            label="Server Groups"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.group.id}
            onRowClick={(r) => setOpenId(r.group.id)}
            empty="No groups yet. A group sorts servers, and a server can be in several."
          />
        </>
      )}
      {dialog?.kind === 'create' && <GroupDialog group={null} onClose={close} />}
      {dialog?.kind === 'edit' && <GroupDialog group={dialog.group} onClose={close} />}
      {dialog?.kind === 'add' && <AddServersDialog group={dialog.group} onClose={close} />}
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

function GroupMembers({ row, actions, onBack }: { row: GroupRow; actions: ReactNode; onBack: () => void }) {
  const { group, health } = row
  const servers = useServersStore((s) => s.servers)
  const groups = useServersStore((s) => s.groups)
  const status = useServersStore((s) => s.status)

  const show = (server: Server) => {
    const { setView, setGroup, select } = useServersStore.getState()
    // Another group's filter would hide it there.
    setGroup(null)
    select(server.id)
    setView('all')
  }
  const remove = (server: Server) =>
    api
      .removeServerFromGroup(group.id, server.id)
      .then(useServersStore.getState().loadGroups)
      .then(() => toast.success(`${server.name} removed from ${group.name}`, { description: 'It stays in All servers.' }))
      .catch((e) => toast.error(`Could not remove ${server.name} from ${group.name}`, { description: String(e) }))

  const columns: Column<Server>[] = [
    {
      id: 'name',
      header: 'Server',
      sort: (s) => s.name,
      cell: (s) => <ServerCell server={s} status={status[s.id]} showAddress />,
    },
    { id: 'role', header: 'Role', sort: (s) => s.role, cell: (s) => <Text value={s.role} /> },
    {
      id: 'others',
      header: 'Other groups',
      cell: (s) => <Text value={groupNames(groups.filter((g) => g.id !== group.id), s.id)} />,
    },
    {
      id: 'actions',
      header: '',
      cell: (s) => (
        <div className="flex justify-end gap-1">
          <Button size="xs" variant="outline" aria-label={`Open ${s.name}`} onClick={() => show(s)}>
            <ServerCog />
            Details
          </Button>
          <Button size="xs" variant="outline" aria-label={`Remove ${s.name} from ${group.name}`} onClick={() => void remove(s)}>
            <FolderMinus />
            Remove from group
          </Button>
        </div>
      ),
    },
  ]
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2">
        <Button size="icon-sm" variant="ghost" aria-label="Back to all groups" title="Back to all groups" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-sm font-semibold">{group.name}</h1>
          {group.description && <p className="text-xs break-words text-muted-foreground">{group.description}</p>}
        </div>
        {actions}
      </div>
      <dl className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        {(
          [
            ['Total Servers', row.total, undefined],
            ['Online', health.online, 'online'],
            ['Warning', health.warning, 'warning'],
            ['Offline', health.offline, 'offline'],
          ] as const
        ).map(([label, value, kind]) => (
          <div key={label} className="flex gap-1.5">
            <dt>{label}</dt>
            <dd>
              <Count value={value} kind={kind} />
            </dd>
          </div>
        ))}
      </dl>
      <ServersTable
        label={`Servers in ${group.name}`}
        columns={columns}
        rows={membersOf(group, servers)}
        rowKey={(s) => s.id}
        empty="No servers in this group yet."
      />
    </>
  )
}
