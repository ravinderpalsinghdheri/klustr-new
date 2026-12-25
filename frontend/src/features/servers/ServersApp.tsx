import { useEffect } from 'react'
import { ChevronDown, SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ReadOnlyToggle } from '@/features/_shared/ReadOnlyToggle'
import { ThemePicker } from '@/features/_shared/ThemePicker'
import { api } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'
import { selectOpenSessions, useServersStore, type ServerTask } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { AllServersView } from './AllServersView'
import { isReachable } from './health'
import { KeysView } from './KeysView'
import { RunbooksView } from './RunbooksView'
import { ServersSidebar } from './ServersSidebar'
import { ServicesView } from './ServicesView'
import { SessionDrawer } from './SessionDrawer'
import { SessionsView } from './SessionsView'
import { UpdatesView } from './UpdatesView'
import { WorkspaceSwitch } from './WorkspaceSwitch'

// Metrics have nothing to watch, so they are read again while they are visible.
const CHECK_INTERVAL_MS = 15_000

export function ServersApp() {
  const visible = useUIStore((s) => s.workspace === 'servers')
  const view = useServersStore((s) => s.view)
  const loadError = useServersStore((s) => s.loadError)

  useEffect(() => {
    const { loadRunbooks, setTasks, applyTask } = useServersStore.getState()
    const unsubscribe = EventsOn('servers:task', (task: ServerTask) => {
      applyTask(task)
      if (task.state === 'failed') toast.error(`${task.title} failed on ${task.serverName}`, { description: task.error })
      if (task.state === 'succeeded') toast.success(`${task.title} finished on ${task.serverName}`)
    })
    loadRunbooks().catch(() => {})
    api.listServerTasks().then(setTasks).catch(() => {})
    return unsubscribe
  }, [])

  useEffect(() => {
    if (!visible) return
    const { load, checkAll } = useServersStore.getState()
    void load().then(checkAll)
    const timer = window.setInterval(checkAll, CHECK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [visible])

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
            <GroupFilter />
          </div>
          <div className="flex items-center gap-1">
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
              {view === 'all' && <AllServersView />}
              {view === 'sessions' && <SessionsView />}
              {view === 'services' && <ServicesView visible={visible} />}
              {view === 'updates' && <UpdatesView />}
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

function GroupFilter() {
  const servers = useServersStore((s) => s.servers)
  const group = useServersStore((s) => s.group)
  const setGroup = useServersStore((s) => s.setGroup)
  const groups = [...new Set(servers.map((s) => s.group).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="text-xs">
          <span className="max-w-48 truncate">{group ?? 'All server groups'}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-auto">
        {/* "g:" keeps a group from ever matching the entry for all of them. */}
        <DropdownMenuRadioGroup
          value={group === null ? 'all' : `g:${group}`}
          onValueChange={(v) => setGroup(v === 'all' ? null : v.slice(2))}
        >
          <DropdownMenuRadioItem value="all">All server groups</DropdownMenuRadioItem>
          {groups.map((g) => (
            <DropdownMenuRadioItem key={g} value={`g:${g}`}>
              {g}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SessionsButton() {
  const open = useServersStore((s) => s.drawerOpen)
  const count = useServersStore(selectOpenSessions)
  const setOpen = useServersStore((s) => s.setDrawerOpen)
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Toggle SSH sessions panel"
      title="Toggle SSH sessions (Cmd/Ctrl+`)"
      onClick={() => setOpen(!open)}
      className={open ? 'text-foreground' : 'text-muted-foreground'}
    >
      <SquareTerminal />
      <span className="text-xs">{count > 0 ? `${count} terminal${count === 1 ? '' : 's'}` : 'Terminal'}</span>
    </Button>
  )
}

function ServersStatusBar() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const sessions = useServersStore(selectOpenSessions)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const reachable = servers.filter((s) => isReachable(status[s.id])).length
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-background px-3 font-mono text-[10px] text-muted-foreground">
      <span>
        {reachable} of {servers.length} servers reachable
      </span>
      <span>
        {sessions} SSH session{sessions === 1 ? '' : 's'} open
      </span>
      {readOnly && <span className="text-primary">read-only</span>}
    </footer>
  )
}
