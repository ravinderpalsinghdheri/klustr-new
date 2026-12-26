import { useState } from 'react'
import { ChevronRight, RefreshCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useUIStore } from '@/store/ui'
import { selectGroup, INSTALL_TITLE, useServersStore, type Server } from '@/store/servers'
import { HEALTH_TEXT, inGroup, isReachable, listCount, updateCount } from './health'
import { ConfirmDialog, ViewHeader } from './parts'
import { TaskList } from './TaskList'

export function UpdatesView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const group = useServersStore(selectGroup)
  const tasks = useServersStore((s) => s.tasks)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const { checkUpdates, applyTask } = useServersStore.getState()
  const [confirm, setConfirm] = useState<Server[] | null>(null)

  const scoped = servers.filter((s) => inGroup(s, group))
  const reachable = scoped.filter((s) => isReachable(status[s.id]))
  const installs = tasks.filter((t) => t.title === INSTALL_TITLE)
  const installing = (id: string) => installs.some((t) => t.serverId === id && t.state === 'running')
  const installable = reachable.filter(
    (s) => updateCount(updates[s.id]) > 0 && status[s.id]?.platform === 'linux' && !installing(s.id),
  )
  const checking = reachable.some((s) => updates[s.id]?.checking)

  const install = async (list: Server[]) => {
    for (const s of list) {
      try {
        applyTask(await api.installServerUpdates(s.id))
      } catch (e) {
        toast.error(`Updates were not started on ${s.name}`, { description: String(e) })
      }
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewHeader title="Updates" count={listCount(scoped.length, scoped.length, 'server', group?.name ?? null)}>
        <Button
          size="sm"
          variant="ghost"
          className="gap-1.5 text-xs"
          disabled={checking || reachable.length === 0}
          onClick={() => reachable.forEach((s) => void checkUpdates(s.id, true))}
        >
          <RefreshCcw className={checking ? 'size-3 animate-spin' : 'size-3'} />
          Check again
        </Button>
        <Button size="sm" disabled={readOnly || installable.length === 0} onClick={() => setConfirm(installable)}>
          Install all
        </Button>
      </ViewHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {scoped.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No servers yet.</p>}
        {scoped.map((s) => (
          <ServerUpdatesRow
            key={s.id}
            server={s}
            installing={installing(s.id)}
            canInstall={!readOnly && installable.includes(s)}
            onInstall={() => setConfirm([s])}
          />
        ))}
      </div>
      <TaskList title="Installs" tasks={installs} />
      {confirm && (
        <ConfirmDialog
          title={confirm.length === 1 ? `Install updates on ${confirm[0].name}?` : `Install updates on ${confirm.length} servers?`}
          action="Install"
          onConfirm={() => void install(confirm)}
          onClose={() => setConfirm(null)}
        >
          {confirm.length > 1 && `${confirm.map((s) => s.name).join(', ')}. They are updated at the same time. `}
          Services that are updated may restart. No server is rebooted.
        </ConfirmDialog>
      )}
    </div>
  )
}

function ServerUpdatesRow({
  server,
  installing,
  canInstall,
  onInstall,
}: {
  server: Server
  installing: boolean
  canInstall: boolean
  onInstall: () => void
}) {
  const [open, setOpen] = useState(false)
  const status = useServersStore((s) => s.status[server.id])
  const updates = useServersStore((s) => s.updates[server.id])
  const packages = updates?.data?.packages ?? []
  const security = packages.filter((p) => p.security).length
  const summary = !isReachable(status)
    ? 'Unknown'
    : updates?.error
      ? updates.error
      : !updates?.data
        ? 'Checking…'
        : !updates.data.manager
          ? 'No supported package manager'
          : packages.length === 0
            ? 'Current'
            : `${packages.length} update${packages.length === 1 ? '' : 's'}${security > 0 ? `, ${security} for security` : ''}`
  return (
    <div className="border-b border-border">
      <div className="flex min-h-9 items-center gap-3 px-4 py-1.5 text-sm transition-colors hover:bg-muted/50">
        <button
          type="button"
          aria-expanded={open}
          disabled={packages.length === 0}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronRight
            className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''} ${packages.length === 0 ? 'opacity-0' : ''}`}
          />
          <span className="font-medium">{server.name}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={summary}>{summary}</span>
        </button>
        {updates?.data?.rebootRequired && (
          <span className={`shrink-0 text-xs ${HEALTH_TEXT.warning}`}>Reboot needed</span>
        )}
        {(packages.length > 0 || installing) && (
          <Button
            size="xs"
            variant="outline"
            disabled={!canInstall}
            title={status?.platform === 'windows' ? 'Windows does not allow installing updates over SSH' : undefined}
            onClick={onInstall}
          >
            {installing ? 'Installing…' : 'Install'}
          </Button>
        )}
      </div>
      {updates?.data?.note && <p className={`px-10 pb-2 text-xs ${HEALTH_TEXT.warning}`}>{updates.data.note}</p>}
      {open && packages.length > 0 && (
        <ul className="px-10 pb-3 text-xs">
          {packages.map((p, i) => (
            <li key={`${p.name}-${i}`} className="flex gap-3 border-t border-border/60 py-1 first:border-t-0">
              <span className="min-w-0 flex-1 truncate font-mono">{p.name}</span>
              {p.security && <span className={HEALTH_TEXT.warning}>Security</span>}
              <span className="font-mono text-muted-foreground">
                {p.current && `${p.current} → `}
                {p.available}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
