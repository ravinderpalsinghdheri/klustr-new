import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { clampWidth, type ColumnId, type Layout } from '@/store/fileColumns'
import type { Sort, SortKey } from '@/store/serverFiles'
import { useTabReorder } from '../useTabReorder'
import { columnLabel, FILE_COLUMNS } from './fileColumns'

type Props = {
  className: string
  columns: ColumnId[]
  sorts: SortKey[]
  sort: Sort
  onSort: (sort: Sort) => void
  // Set where columns can be moved and resized. The widths are saved once the
  // border is let go.
  layout?: {
    widths: Layout['widths']
    onResize: (widths: Layout['widths'], done: boolean) => void
    onMove: (id: ColumnId, to: number) => void
  }
}

const STEP = 16

export function ListHeader({ className, columns, sorts, sort, onSort, layout }: Props) {
  const { rowRef, onPointerDown, styleOf, draggedId } = useTabReorder({ onMove: (id, to) => layout?.onMove(id as ColumnId, to) })
  const Arrow = sort.desc ? ArrowDown : ArrowUp

  const onKeyDown = (e: KeyboardEvent, id: ColumnId) => {
    // The list would open the selected file.
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
    if (!layout || !e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    e.stopPropagation()
    const to = columns.indexOf(id) + (e.key === 'ArrowLeft' ? -1 : 1)
    if (to >= 0 && to < columns.length) layout.onMove(id, to)
  }

  return (
    <div ref={rowRef} role="row" className={cn(className, 'sticky top-0 z-10 h-[33px] items-center border-b border-border bg-background tracking-wide text-muted-foreground')}>
      {columns.map((id) => {
        const active = sort.key === id
        const label = columnLabel(id)
        return (
          <div
            key={id}
            role="columnheader"
            data-tab={id}
            aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
            style={styleOf(id)}
            onPointerDown={layout && ((e) => onPointerDown(e, id))}
            className={cn(
              'relative flex h-full min-w-0 items-center font-medium',
              !layout && id !== 'name' && FILE_COLUMNS[id].end && 'justify-end',
              layout && 'touch-none',
              draggedId === id && 'z-10 rounded-sm bg-muted text-foreground',
            )}
          >
            {sorts.includes(id) ? (
              <button
                type="button"
                title={layout ? `${label}: click to sort, drag to move` : undefined}
                className={cn(
                  'flex min-w-0 cursor-pointer items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  active && (layout ? 'text-primary hover:text-primary' : 'text-foreground'),
                )}
                onKeyDown={(e) => onKeyDown(e, id)}
                onClick={() => onSort({ key: id, desc: active ? !sort.desc : id === 'modified' || id === 'size' })}
              >
                <span className="truncate">{label}</span>
                {active ? <Arrow className="size-3 shrink-0" aria-hidden /> : !layout && <ChevronsUpDown className="size-3 opacity-30" aria-hidden />}
              </button>
            ) : (
              label
            )}
            {layout && <ResizeHandle id={id} label={label} {...layout} />}
          </div>
        )
      })}
    </div>
  )
}

function ResizeHandle({ id, label, widths, onResize }: { id: ColumnId; label: string } & Pick<NonNullable<Props['layout']>, 'widths' | 'onResize'>) {
  const [from, setFrom] = useState<{ x: number; width: number; widths: Layout['widths'] } | null>(null)
  // A name that still fills the panel would give way to every other column, and
  // the border would not follow the pointer. So it gets the width it has.
  const measure = (handle: HTMLElement) => {
    const cell = handle.parentElement!
    const name = cell.parentElement!.querySelector<HTMLElement>('[data-tab=name]')
    return { width: cell.offsetWidth, widths: { ...widths, name: widths.name ?? clampWidth('name', name?.offsetWidth ?? 0) } }
  }
  const end = (e: PointerEvent) => {
    if (!from) return
    setFrom(null)
    if (e.clientX !== from.x) onResize({ ...from.widths, [id]: clampWidth(id, from.width + e.clientX - from.x) }, true)
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      data-no-drag
      aria-orientation="vertical"
      aria-label={`Resize ${label}`}
      title="Drag to resize. Double-click for the default width."
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        setFrom({ x: e.clientX, ...measure(e.currentTarget) })
      }}
      onPointerMove={(e) => from && e.clientX !== from.x && onResize({ ...from.widths, [id]: clampWidth(id, from.width + e.clientX - from.x) }, false)}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onResize(Object.fromEntries(Object.entries(widths).filter(([other]) => other !== id)), true)}
      onKeyDown={(e) => {
        if (e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        e.stopPropagation()
        const now = measure(e.currentTarget)
        onResize({ ...now.widths, [id]: clampWidth(id, now.width + (e.key === 'ArrowLeft' ? -STEP : STEP)) }, true)
      }}
      className="absolute inset-y-0 -right-3 z-10 w-3 cursor-col-resize touch-none outline-none after:absolute after:inset-y-2 after:left-1/2 after:w-px after:bg-border hover:after:bg-primary focus-visible:after:bg-primary"
    />
  )
}
