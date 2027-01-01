import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { GripVertical } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Server } from '@/store/servers'
import { CARDS, useServerLayout, type CardId } from '@/store/serverLayout'
import { ConfirmDialog } from './parts'
import { useTabReorder } from './useTabReorder'

const TITLES: Record<CardId, string> = { usage: 'Usage', history: 'History', system: 'System', services: 'Services', connection: 'Connection' }

type Props = {
  serverId: string
  // Left out where there is nothing to show, as for a server that is offline.
  cards: Record<CardId, ReactNode>
  // Above the cards, and never moved.
  children: ReactNode
}

export function DetailCards({ serverId, cards, children }: Props) {
  const customize = useServerLayout((s) => s.customize)
  const order = useServerLayout((s) => s.orders[serverId]) ?? CARDS
  const shown = order.filter((id) => cards[id])
  const move = (id: string, to: number) => useServerLayout.getState().moveCard(serverId, shown, id as CardId, to)
  const { rowRef, onPointerDown, styleOf, draggedId, slot } = useTabReorder({ axis: 'y', onMove: move })

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, id: CardId) => {
    const to = shown.indexOf(id) + (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0)
    if (draggedId || to === shown.indexOf(id)) return
    e.preventDefault()
    if (to < 0 || to >= shown.length) return
    const handle = e.currentTarget
    flushSync(() => move(id, to))
    // Moving it in the page takes the focus away.
    handle.focus()
  }

  return (
    <div
      ref={rowRef}
      className={cn('relative min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-4', draggedId && 'cursor-grabbing select-none')}
    >
      {slot && (
        <span
          aria-hidden
          data-drop-slot
          className="pointer-events-none absolute inset-x-6 rounded-md border border-dashed border-primary bg-primary/20"
          style={slot}
        />
      )}
      {children}
      {shown.map((id) => (
        <div
          key={id}
          data-tab={id}
          style={styleOf(id)}
          className={cn(
            'relative rounded-md',
            draggedId && id !== draggedId && 'transition-transform duration-150 ease-out motion-reduce:transition-none',
            id === draggedId && 'pointer-events-none z-10 bg-background opacity-90 shadow-lg ring-1 ring-primary',
          )}
        >
          {customize && (
            <button
              type="button"
              aria-label={`Move ${TITLES[id]}`}
              title="Drag to move, or use the arrow keys"
              onPointerDown={(e) => onPointerDown(e, id)}
              onKeyDown={(e) => onKeyDown(e, id)}
              className="absolute top-4 left-0.5 z-10 flex h-4 w-3.5 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/60 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <GripVertical className="size-3.5" />
            </button>
          )}
          {cards[id]}
        </div>
      ))}
    </div>
  )
}

export function LayoutControls({ server }: { server: Server }) {
  const customize = useServerLayout((s) => s.customize)
  const { setCustomize, resetOrder } = useServerLayout.getState()
  const [asking, setAsking] = useState(false)
  return (
    <div className="flex h-4 items-center gap-3 text-[11px] text-muted-foreground">
      {customize && (
        <button type="button" onClick={() => setAsking(true)} className="underline-offset-4 hover:text-foreground hover:underline">
          Reset Layout
        </button>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={customize}
        title={customize ? 'Cards can be moved by their handles' : 'Lets you move the cards below'}
        onClick={() => setCustomize(!customize)}
        className="inline-flex items-center gap-1.5 hover:text-foreground"
      >
        Customize Layout
        <span
          aria-hidden
          className={cn('inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors', customize ? 'bg-primary' : 'bg-muted-foreground/30')}
        >
          <span
            className={cn('size-2.5 rounded-full bg-white shadow-sm transition-transform duration-200', customize ? 'translate-x-3' : 'translate-x-0.5')}
          />
        </span>
      </button>
      {asking && (
        <ConfirmDialog title={`Reset the layout of ${server.name}?`} action="Reset" onConfirm={() => resetOrder(server.id)} onClose={() => setAsking(false)}>
          The cards go back to Usage, History, System, Services, Connection. Other servers keep their layout.
        </ConfirmDialog>
      )}
    </div>
  )
}
