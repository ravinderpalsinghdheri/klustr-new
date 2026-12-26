import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useTabReorder } from '@/features/servers/useTabReorder'
import { describe } from './state'
import { tabLabel, useShellStore, type ShellTab } from './store'

type Props = {
  onSelect: (tab: ShellTab) => void
  onClose: (tab: ShellTab) => void
  onNew: () => void
  onReordered: () => void
}

export function ShellTabs({ onSelect, onClose, onNew, onReordered }: Props) {
  const tabs = useShellStore((s) => s.tabs)
  const activeId = useShellStore((s) => s.activeId)
  const move = useShellStore((s) => s.move)
  const { rowRef, onPointerDown, styleOf, draggedId, slot } = useTabReorder({ onMove: move, onDone: onReordered })
  return (
    <div
      ref={rowRef}
      className={cn('relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto', draggedId && 'cursor-grabbing select-none')}
    >
      {slot && (
        <span
          aria-hidden
          className="pointer-events-none absolute h-7 rounded border border-dashed border-primary bg-primary/20"
          style={slot}
        />
      )}
      {tabs.map((tab) => {
        const { id, user, host, port } = tab.info
        const state = describe(tab.info)
        const dragged = id === draggedId
        return (
          <div
            key={id}
            data-tab={id}
            onPointerDown={(e) => onPointerDown(e, id)}
            style={styleOf(id)}
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 rounded border px-2 text-xs',
              // At rest a transform must not be animated, or the row would slide
              // once more when the new order is in place.
              draggedId
                ? !dragged && 'transition-transform duration-150 ease-out motion-reduce:transition-none'
                : 'transition-[color,background-color,border-color,box-shadow]',
              id === activeId
                ? 'border-border bg-background text-foreground shadow-sm'
                : 'border-transparent text-muted-foreground hover:bg-muted/50',
              dragged && 'pointer-events-none z-10 border-primary bg-background text-foreground opacity-90 shadow-lg',
            )}
          >
            <button
              type="button"
              aria-current={id === activeId}
              title={`${user}@${host}:${port}, ${state.label}`}
              onClick={() => onSelect(tab)}
              className="flex items-center gap-1.5 outline-none"
            >
              <span role="img" aria-label={state.label} className={cn('size-2 shrink-0 rounded-full', state.dot)} />
              <span className="max-w-[200px] truncate">{tabLabel(tab)}</span>
            </button>
            <button
              type="button"
              data-no-drag
              aria-label="Close session"
              title="Close session"
              onClick={() => onClose(tab)}
              className="flex size-4 items-center justify-center rounded opacity-60 hover:bg-muted hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        )
      })}
      <Button size="icon-xs" variant="ghost" className="ml-1 shrink-0" aria-label="New session" title="New session" onClick={onNew}>
        <Plus />
      </Button>
    </div>
  )
}
