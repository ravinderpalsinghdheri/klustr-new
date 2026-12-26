import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useServersStore, type SSHSession } from '@/store/servers'
import { SESSION_DOT, SESSION_LABEL } from './sessionState'
import { useTabReorder } from './useTabReorder'

type Props = {
  label: (session: SSHSession) => string
  onSelect: (session: SSHSession) => void
  onClose: (session: SSHSession) => void
  onReordered: () => void
  children: ReactNode
}

export function SessionTabs({ label, onSelect, onClose, onReordered, children }: Props) {
  const sessions = useServersStore((s) => s.sessions)
  const activeId = useServersStore((s) => s.activeSessionId)
  const moveSession = useServersStore((s) => s.moveSession)
  const { rowRef, onPointerDown, styleOf, draggedId, slot } = useTabReorder({ onMove: moveSession, onDone: onReordered })
  return (
    <div
      ref={rowRef}
      className={cn('relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto', draggedId && 'cursor-grabbing select-none')}
    >
      {slot && (
        <span
          aria-hidden
          data-drop-slot
          className="pointer-events-none absolute h-7 rounded border border-dashed border-primary bg-primary/20"
          style={slot}
        />
      )}
      {sessions.map((session) => {
        const name = label(session)
        const dragged = session.id === draggedId
        return (
          <div
            key={session.id}
            data-tab={session.id}
            onPointerDown={(e) => onPointerDown(e, session.id)}
            style={styleOf(session.id)}
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 rounded border px-2 text-xs',
              // At rest a transform must not be animated, or the row would slide
              // once more when the new order is in place.
              draggedId
                ? !dragged && 'transition-transform duration-150 ease-out motion-reduce:transition-none'
                : 'transition-[color,background-color,border-color,box-shadow]',
              session.id === activeId
                ? 'border-border bg-background text-foreground shadow-sm'
                : 'border-transparent text-muted-foreground hover:bg-muted/50',
              dragged && 'pointer-events-none z-10 border-primary bg-background text-foreground opacity-90 shadow-lg',
            )}
          >
            <button
              type="button"
              aria-current={session.id === activeId}
              title={`${name}: ${SESSION_LABEL[session.state]}`}
              onClick={() => onSelect(session)}
              className="flex items-center gap-1.5 outline-none"
            >
              <span role="img" aria-label={SESSION_LABEL[session.state]} className={cn('size-2 shrink-0 rounded-full', SESSION_DOT[session.state])} />
              <span className="max-w-[200px] truncate">{name}</span>
            </button>
            <button
              type="button"
              data-no-drag
              aria-label="Close session"
              title="Close session"
              onClick={() => onClose(session)}
              className="flex size-4 items-center justify-center rounded opacity-60 hover:bg-muted hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        )
      })}
      {children}
    </div>
  )
}
