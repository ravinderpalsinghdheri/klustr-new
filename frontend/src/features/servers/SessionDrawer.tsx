import { lazy, Suspense, useRef, useState } from 'react'
import { Copy, Eraser, Maximize2, Minimize2, RefreshCw, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useDrawerResize } from '@/features/terminal/useDrawerResize'
import { serverById, useServersStore } from '@/store/servers'
import { useTerminalStore } from '@/store/terminals'
import { useUIStore } from '@/store/ui'
import { NewSessionMenu } from './NewSessionMenu'
import { SessionStatusBar } from './SessionStatusBar'
import { SESSION_DOT, SESSION_LABEL } from './sessionState'
import type { SshTerminalHandle } from './SshTerminal'

const SshTerminal = lazy(() => import('./SshTerminal').then((m) => ({ default: m.SshTerminal })))

// The SSH counterpart of TerminalDrawer. Hiding it keeps the sessions running.
export function SessionDrawer() {
  const servers = useServersStore((s) => s.servers)
  const sessions = useServersStore((s) => s.sessions)
  const activeId = useServersStore((s) => s.activeSessionId)
  const open = useServersStore((s) => s.drawerOpen)
  const { setActiveSession, closeSession, setDrawerOpen } = useServersStore.getState()
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const height = useTerminalStore((s) => s.drawerHeight)
  const onMouseDownResize = useDrawerResize()
  const [wantsFullscreen, setFullscreen] = useState(false)
  const terminals = useRef(new Map<string, SshTerminalHandle>())
  if (!open && sessions.length === 0) return null

  const active = sessions.find((s) => s.id === activeId)
  const server = active && serverById(servers, active.serverId)
  const terminal = () => (activeId ? terminals.current.get(activeId) : undefined)
  const fullscreen = wantsFullscreen && sessions.length > 0

  return (
    <div
      className={cn(
        'flex shrink-0 flex-col border-t border-border bg-card',
        // The application's status bar, 6 high, stays in sight.
        fullscreen && 'fixed inset-x-0 top-0 bottom-6 z-40 border-t-0',
        !open && 'hidden',
      )}
      style={fullscreen ? undefined : { height }}
    >
      {!fullscreen && (
        <div
          role="separator"
          aria-orientation="horizontal"
          title="Drag to resize"
          onMouseDown={onMouseDownResize}
          className="-mt-px h-1 shrink-0 cursor-row-resize bg-transparent hover:bg-primary/40"
        />
      )}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((session) => {
            const name = serverById(servers, session.serverId)?.name
            return (
              <div
                key={session.id}
                className={cn(
                  'flex h-7 shrink-0 items-center gap-1.5 rounded border px-2 text-xs transition',
                  session.id === activeId
                    ? 'border-border bg-background text-foreground shadow-sm'
                    : 'border-transparent text-muted-foreground hover:bg-muted/50',
                )}
              >
                <button
                  type="button"
                  aria-current={session.id === activeId}
                  title={`${name}: ${SESSION_LABEL[session.state]}`}
                  onClick={() => {
                    setActiveSession(session.id)
                    terminals.current.get(session.id)?.focus()
                  }}
                  className="flex items-center gap-1.5 outline-none"
                >
                  <span role="img" aria-label={SESSION_LABEL[session.state]} className={cn('size-2 shrink-0 rounded-full', SESSION_DOT[session.state])} />
                  <span className="max-w-[200px] truncate">{name}</span>
                </button>
                <button
                  type="button"
                  aria-label="Close session"
                  title="Close session"
                  onClick={() => closeSession(session.id)}
                  className="flex size-4 items-center justify-center rounded opacity-60 hover:bg-muted hover:opacity-100"
                >
                  <X className="size-3" />
                </button>
              </div>
            )
          })}
          <NewSessionMenu onClosed={() => terminal()?.focus()} />
        </div>
        {active && (
          <div role="toolbar" aria-label="Terminal" className="flex shrink-0 items-center gap-0.5 border-r border-border pr-1">
            <Tool icon={Copy} label="Copy output" onClick={() => terminal()?.copyOutput()} />
            <Tool icon={Eraser} label="Clear terminal" onClick={() => terminal()?.clear()} />
            <Tool icon={RefreshCw} label="Reconnect" disabled={readOnly} onClick={() => terminal()?.reconnect()} />
            <Tool
              icon={fullscreen ? Minimize2 : Maximize2}
              label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              onClick={() => {
                setFullscreen(!fullscreen)
                terminal()?.focus()
              }}
            />
          </div>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="Hide sessions" title="Hide sessions" onClick={() => setDrawerOpen(false)}>
          <X />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {sessions.length === 0 && (
          <p className="m-auto text-xs text-muted-foreground">No sessions open. Use + to connect to a server.</p>
        )}
        <Suspense fallback={<p className="m-auto text-xs text-muted-foreground">Loading terminal…</p>}>
          {sessions.map((session) => (
            <SshTerminal
              key={session.id}
              sessionId={session.id}
              serverId={session.serverId}
              active={open && session.id === activeId}
              ref={(handle) => {
                if (handle) terminals.current.set(session.id, handle)
                else terminals.current.delete(session.id)
              }}
            />
          ))}
        </Suspense>
      </div>
      {active && server && (
        <SessionStatusBar
          server={server}
          state={active.state}
          readOnly={readOnly}
          onDisconnect={() => terminal()?.disconnect()}
          onReconnect={() => terminal()?.reconnect()}
        />
      )}
    </div>
  )
}

function Tool({ icon: Icon, label, disabled, onClick }: { icon: LucideIcon; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon />
    </Button>
  )
}
