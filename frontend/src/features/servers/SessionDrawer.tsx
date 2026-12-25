import { lazy, Suspense, useCallback } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useDrawerResize } from '@/features/terminal/useDrawerResize'
import { serverById, useServersStore } from '@/store/servers'
import { useTerminalStore } from '@/store/terminals'
import { NewSessionMenu } from './SessionsView'

const TerminalTab = lazy(() =>
  import('@/features/terminal/TerminalTab').then((m) => ({ default: m.TerminalTab })),
)

// The SSH counterpart of TerminalDrawer. Hiding it keeps the sessions running.
export function SessionDrawer() {
  const servers = useServersStore((s) => s.servers)
  const sessions = useServersStore((s) => s.sessions)
  const activeId = useServersStore((s) => s.activeSessionId)
  const open = useServersStore((s) => s.drawerOpen)
  const { setActiveSession, closeSession, setDrawerOpen } = useServersStore.getState()
  const height = useTerminalStore((s) => s.drawerHeight)
  const onMouseDownResize = useDrawerResize()
  if (!open && sessions.length === 0) return null

  return (
    <div className={cn('flex shrink-0 flex-col border-t border-border bg-card', !open && 'hidden')} style={{ height }}>
      <div
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize"
        onMouseDown={onMouseDownResize}
        className="-mt-px h-1 cursor-row-resize bg-transparent hover:bg-primary/40"
      />
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((session) => (
            <div
              key={session.id}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded border px-2 text-xs transition',
                session.id === activeId
                  ? 'border-border bg-background text-foreground shadow-sm'
                  : 'border-transparent text-muted-foreground hover:bg-muted/50',
              )}
            >
              <button type="button" onClick={() => setActiveSession(session.id)} className="max-w-[200px] truncate outline-none">
                {serverById(servers, session.serverId)?.name}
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
          ))}
          <NewSessionMenu compact />
        </div>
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
            <Session
              key={session.id}
              id={session.id}
              serverId={session.serverId}
              name={serverById(servers, session.serverId)?.name ?? ''}
              active={open && session.id === activeId}
            />
          ))}
        </Suspense>
      </div>
    </div>
  )
}

function Session({ id, serverId, name, active }: { id: string; serverId: string; name: string; active: boolean }) {
  const onClosedChange = useCallback((closed: boolean) => useServersStore.getState().setSessionClosed(id, closed), [id])
  return <TerminalTab tabId={id} serverId={serverId} contextName={name} active={active} onClosedChange={onClosedChange} />
}
