import { lazy, Suspense, useRef, useState } from 'react'
import { Copy, Eraser, Maximize2, Minimize2, Minus, RefreshCw, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useDrawerResize } from '@/features/terminal/useDrawerResize'
import { selectOpenSessions, serverById, useServersStore, type SSHSession } from '@/store/servers'
import { useTerminalStore } from '@/store/terminals'
import { useUIStore } from '@/store/ui'
import { NewSessionMenu } from './NewSessionMenu'
import { ConfirmDialog } from './parts'
import { SessionStatusBar } from './SessionStatusBar'
import { SESSION_DOT, SESSION_LABEL } from './sessionState'
import type { SshTerminalHandle } from './SshTerminal'

const SshTerminal = lazy(() => import('./SshTerminal').then((m) => ({ default: m.SshTerminal })))

// The SSH counterpart of TerminalDrawer. Hiding it keeps the sessions running;
// closing it ends them.
export function SessionDrawer() {
  const servers = useServersStore((s) => s.servers)
  const sessions = useServersStore((s) => s.sessions)
  const activeId = useServersStore((s) => s.activeSessionId)
  const open = useServersStore((s) => s.drawerOpen)
  const openCount = useServersStore(selectOpenSessions)
  const { setActiveSession, closeSession, closeAllSessions, setDrawerOpen } = useServersStore.getState()
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const height = useTerminalStore((s) => s.drawerHeight)
  const onMouseDownResize = useDrawerResize()
  const [wantsFullscreen, setFullscreen] = useState(false)
  const terminals = useRef(new Map<string, SshTerminalHandle>())
  // The session whose closing is being confirmed, or all of them.
  const [closing, setClosing] = useState<SSHSession | 'all' | null>(null)
  const [shown, setShown] = useState(open)
  const [sliding, setSliding] = useState(false)
  if (open !== shown) {
    setShown(open)
    setSliding(true)
    if (sessions.length === 0) setFullscreen(false)
  }

  const active = sessions.find((s) => s.id === activeId)
  const server = active && serverById(servers, active.serverId)
  const terminal = () => (activeId ? terminals.current.get(activeId) : undefined)
  const fullscreen = wantsFullscreen && sessions.length > 0
  // The application's status bar, 6 high, stays in sight.
  const panelHeight = fullscreen ? 'calc(100vh - 1.5rem)' : height
  const label = (session: SSHSession) => {
    const name = serverById(servers, session.serverId)?.name ?? ''
    return session.number > 1 ? `${name} (${session.number})` : name
  }
  const requestClose = (target: SSHSession | 'all') => {
    if (target === 'all' ? openCount === 0 : target.state === 'disconnected') {
      if (target === 'all') closeAllSessions()
      else closeSession(target.id)
      return
    }
    setClosing(target)
  }

  return (
    <>
      <div
        inert={!open}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === 'height') setSliding(false)
        }}
        className={cn(
          'shrink-0 overflow-clip',
          fullscreen && 'fixed inset-x-0 bottom-6 z-40',
          // Only while it slides: dragging the edge has to follow the mouse.
          sliding && 'transition-[height,visibility] duration-500 ease-in-out motion-reduce:transition-none',
          !open && 'invisible',
        )}
        style={{ height: open ? panelHeight : 0 }}
      >
        {(sessions.length > 0 || sliding) && (
          // Keeps its height while the panel slides, so the shells are not resized.
          <div className={cn('flex flex-col bg-card', !fullscreen && 'border-t border-border')} style={{ height: panelHeight }}>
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
                const name = label(session)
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
                      onClick={() => requestClose(session)}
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
            <Tool icon={Minus} label="Hide panel (sessions keep running)" onClick={() => setDrawerOpen(false)} />
            <Tool icon={X} label="Close all sessions" onClick={() => requestClose('all')} />
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <Suspense fallback={<p className="m-auto text-xs text-muted-foreground">Loading terminal…</p>}>
              {sessions.map((session) => (
                <SshTerminal
                  key={session.id}
                  sessionId={session.id}
                  serverId={session.serverId}
                  active={session.id === activeId}
                  visible={open}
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
        )}
      </div>
      {closing && (
        <ConfirmDialog
          title={closing === 'all' ? 'Close all SSH sessions?' : 'Close SSH session?'}
          action={closing === 'all' ? 'Close all' : 'Close session'}
          destructive
          onConfirm={() => (closing === 'all' ? closeAllSessions() : closeSession(closing.id))}
          onClose={() => {
            setClosing(null)
            // Once the dialog has let go of the focus.
            setTimeout(() => terminal()?.focus())
          }}
        >
          {closing === 'all'
            ? `This will disconnect ${openCount} session${openCount === 1 ? '' : 's'}. Any running commands may stop.`
            : `This will disconnect from ${serverById(servers, closing.serverId)?.name}. Any running command may stop.`}
        </ConfirmDialog>
      )}
    </>
  )
}

function Tool({ icon: Icon, label, disabled, onClick }: { icon: LucideIcon; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon />
    </Button>
  )
}
