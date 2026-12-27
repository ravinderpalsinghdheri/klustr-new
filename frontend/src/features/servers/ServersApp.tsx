import { useEffect } from 'react'
import { Server, SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppVersionLink } from '@/features/_shared/AppVersionLink'
import { ReadOnlyToggle } from '@/features/_shared/ReadOnlyToggle'
import { TerminalToggle } from '@/features/_shared/TerminalToggle'
import { ThemePicker } from '@/features/_shared/ThemePicker'
import { DedicatedShellButton } from '@/features/shell/DedicatedShellButton'
import { api } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { selectOpenSessions, useServersStore, type ServerTask } from '@/store/servers'
import { useServerFiles, type FileLink, type Transfer } from '@/store/serverFiles'
import { useUIStore } from '@/store/ui'
import { AllServersView } from './AllServersView'
import { connectionHealth, HEALTH_DOT, HEALTH_TEXT, isReachable } from './health'
import { announceTransfer } from './files/transferText'
import { FilesView } from './files/FilesView'
import { ServerTransferView } from './files/ServerTransferView'
import { GroupsView } from './GroupsView'
import { KeysView } from './KeysView'
import { RunbooksView } from './RunbooksView'
import { ServersSidebar } from './ServersSidebar'
import { ServicesView } from './ServicesView'
import { SessionDrawer } from './SessionDrawer'
import { TelnetView } from './TelnetView'
import { UpdatesView } from './UpdatesView'
import { WorkspaceSwitch } from './WorkspaceSwitch'

export function ServersApp() {
  const visible = useUIStore((s) => s.workspace === 'servers')
  const view = useServersStore((s) => s.view)
  const filesFor = useServersStore((s) => s.filesFor)
  const loadError = useServersStore((s) => s.loadError)

  useEffect(() => {
    const { loadRunbooks, setTasks, applyTask } = useServersStore.getState()
    const unsubscribe = EventsOn('servers:task', (task: ServerTask) => {
      applyTask(task)
      if (task.state === 'failed') toast.error(`${task.title} failed on ${task.serverName}`, { description: task.error })
      if (task.state === 'succeeded') toast.success(`${task.title} finished on ${task.serverName}`)
    })
    const stopTransfers = EventsOn('servers:transfer', (transfer: Transfer) => {
      useServerFiles.getState().applyTransfer(transfer)
      announceTransfer(transfer)
    })
    const stopLinks = EventsOn('servers:files-link', (link: FileLink) => useServerFiles.getState().applyLink(link))
    loadRunbooks().catch(() => {})
    api.listServerTransfers().then(useServerFiles.getState().setTransfers).catch(() => {})
    api.listServerTasks().then(setTasks).catch(() => {})
    return () => {
      unsubscribe()
      stopTransfers()
      stopLinks()
    }
  }, [])

  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '`' || (!e.metaKey && !e.ctrlKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      const { drawerOpen, setDrawerOpen } = useServersStore.getState()
      setDrawerOpen(!drawerOpen)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])

  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight">Infrastructure</span>
            <WorkspaceSwitch />
          </div>
          <div className="flex items-center gap-1">
            <DedicatedShellButton />
            <SessionsButton />
            <ReadOnlyToggle />
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            <ThemePicker />
          </div>
        </header>
        <div className="flex flex-1 overflow-hidden">
          <ServersSidebar />
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {loadError && (
              <p role="alert" className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
                {loadError}
              </p>
            )}
            <main className="flex min-h-0 flex-1 overflow-hidden">
              {view === 'all' && (
                <>
                  {/* Stays, so that its filters and the open details are there again afterwards. */}
                  <div className={filesFor ? 'hidden' : 'contents'}><AllServersView /></div>
                  {filesFor && <ServerTransferView key={filesFor} serverId={filesFor} />}
                </>
              )}
              {view === 'groups' && <GroupsView />}
              {view === 'files' && <FilesView />}
              {view === 'services' && <ServicesView visible={visible} />}
              {view === 'updates' && <UpdatesView />}
              {view === 'telnet' && <TelnetView visible={visible} />}
              {view === 'runbooks' && <RunbooksView />}
              {view === 'keys' && <KeysView />}
            </main>
            <SessionDrawer />
          </div>
        </div>
        <ServersStatusBar />
        <Toaster position="bottom-right" />
      </div>
    </TooltipProvider>
  )
}

function SessionsButton() {
  const open = useServersStore((s) => s.drawerOpen)
  const count = useServersStore(selectOpenSessions)
  const setOpen = useServersStore((s) => s.setDrawerOpen)
  return (
    <TerminalToggle
      open={open}
      count={count}
      label="Toggle SSH sessions panel"
      hint="Toggle SSH sessions (Cmd/Ctrl+`)"
      onToggle={() => setOpen(!open)}
    />
  )
}

export function ServersStatusBar() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const sessions = useServersStore(selectOpenSessions)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const reachable = servers.filter((s) => isReachable(status[s.id])).length
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-background px-3 text-[10px] text-muted-foreground">
      {servers.length > 0 && (
        <ul aria-label="Server connections" className="flex min-w-0 items-center gap-3 overflow-x-auto [scrollbar-width:none]">
          {servers.map((s) => {
            const health = connectionHealth(status[s.id])
            return (
              <li
                key={s.id}
                className="inline-flex shrink-0 items-center gap-1.5"
                title={health.detail ? `${s.name}: ${health.detail}` : s.name}
              >
                <span aria-hidden className={cn('inline-block size-2 rounded-full', HEALTH_DOT[health.kind])} />
                <span className="max-w-40 truncate font-medium">{s.name}</span>
                <span className={cn('font-mono', HEALTH_TEXT[health.kind])}>{health.label}</span>
              </li>
            )
          })}
        </ul>
      )}
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <Server className="size-3" />
        {reachable} of {servers.length} servers reachable
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <SquareTerminal className="size-3" />
        {sessions} SSH session{sessions === 1 ? '' : 's'} open
      </span>
      {readOnly && <span className="shrink-0 font-mono text-primary">read-only</span>}
      <span className="ml-auto" />
      <AppVersionLink />
    </footer>
  )
}
