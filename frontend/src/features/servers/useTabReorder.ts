import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'

const THRESHOLD = 4
const EDGE = 28
const SCROLL_STEP = 6

// Along the direction of the drag: in a column, left is the top and width the height.
export type Box = { id: string; left: number; width: number }

type Drag = { id: string; offset: number; slot: { left: number; width: number }; shifts: Record<string, number> }

// Where the tab at `from` lands when it is moved by `offset`, and how far the
// others make way. A tab gives way once the dragged one covers half of it.
export function planMove(boxes: Box[], from: number, offset: number) {
  const dragged = boxes[from]
  const last = boxes[boxes.length - 1]
  const left = Math.min(Math.max(dragged.left + offset, boxes[0].left), last.left + last.width - dragged.width)
  const right = left + dragged.width
  let to = from
  while (to < boxes.length - 1 && right > boxes[to + 1].left + boxes[to + 1].width / 2) to++
  if (to === from) while (to > 0 && left < boxes[to - 1].left + boxes[to - 1].width / 2) to--
  const gap = boxes.length > 1 ? boxes[1].left - boxes[0].left - boxes[0].width : 0
  const step = dragged.width + gap
  const shifts: Record<string, number> = {}
  boxes.forEach((box, i) => {
    if (i > from && i <= to) shifts[box.id] = -step
    if (i < from && i >= to) shifts[box.id] = step
  })
  const target = boxes[to]
  const slotLeft = to > from ? target.left + target.width - dragged.width : target.left
  return { to, offset: left - dragged.left, slot: { left: slotLeft, width: dragged.width }, shifts }
}

const AXIS = {
  x: { pointer: 'clientX', scroll: 'scrollLeft', offset: 'offsetLeft', size: 'offsetWidth', start: 'left', end: 'right', move: 'translateX' },
  y: { pointer: 'clientY', scroll: 'scrollTop', offset: 'offsetTop', size: 'offsetHeight', start: 'top', end: 'bottom', move: 'translateY' },
} as const

type Options = { axis?: keyof typeof AXIS; onMove: (id: string, to: number) => void; onDone?: () => void }

// Reorders a row of tabs, or a column of cards, by dragging. Pointer events, because the HTML drag and
// drop of WebKitGTK shows its own ghost image and cannot animate the row.
export function useTabReorder({ axis: direction = 'x', onMove, onDone }: Options) {
  const axis = AXIS[direction]
  const rowRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const stop = useRef(() => {})
  useEffect(() => () => stop.current(), [])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: string) => {
      const row = rowRef.current
      if (event.button !== 0 || !row || (event.target as Element).closest('[data-no-drag]')) return
      stop.current()
      const tab = event.currentTarget.closest<HTMLElement>('[data-tab]')
      if (!tab) return
      const start = event[axis.pointer] + row[axis.scroll]
      let pointer = event[axis.pointer]
      let boxes: Box[] = []
      let from = -1
      let to = -1
      let frame = 0

      const tabs = () => [...row.querySelectorAll<HTMLElement>('[data-tab]')]
      const update = () => {
        const plan = planMove(boxes, from, pointer + row[axis.scroll] - start)
        to = plan.to
        setDrag({ id, offset: plan.offset, slot: plan.slot, shifts: plan.shifts })
      }
      // Reaches the tabs out of sight when there are more than fit.
      const scrollAtEdge = () => {
        const rect = row.getBoundingClientRect()
        const step = pointer < rect[axis.start] + EDGE ? -SCROLL_STEP : pointer > rect[axis.end] - EDGE ? SCROLL_STEP : 0
        const before = row[axis.scroll]
        if (step) row[axis.scroll] += step
        if (row[axis.scroll] !== before) update()
        frame = requestAnimationFrame(scrollAtEdge)
      }
      const begin = () => {
        boxes = tabs().map((el) => ({ id: el.dataset.tab!, left: el[axis.offset], width: el[axis.size] }))
        from = boxes.findIndex((box) => box.id === id)
        if (from < 0 || boxes.length < 2) {
          stop.current()
          return false
        }
        frame = requestAnimationFrame(scrollAtEdge)
        return true
      }
      const finish = (drop: boolean) => {
        const dragging = from >= 0
        stop.current()
        if (!dragging) return
        // The release would otherwise count as a click on the tab.
        const swallow = (e: MouseEvent) => {
          e.preventDefault()
          e.stopPropagation()
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }))

        const before = tab.getBoundingClientRect()[axis.start]
        const unchanged = tabs().every((el, i) => el.dataset.tab === boxes[i]?.id)
        flushSync(() => {
          if (drop && unchanged && to !== from) onMove(id, to)
          setDrag(null)
        })
        const rest = before - tab.getBoundingClientRect()[axis.start]
        if (rest && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          tab.animate?.([{ transform: `${axis.move}(${rest}px)` }, { transform: 'none' }], { duration: 150, easing: 'ease-out' })
        }
        onDone?.()
      }

      const move = (e: PointerEvent) => {
        // The button was let go where the app could not see it.
        if (e.buttons === 0) return finish(from >= 0)
        pointer = e[axis.pointer]
        if (from < 0 && (Math.abs(pointer + row[axis.scroll] - start) < THRESHOLD || !begin())) return
        update()
      }
      const up = () => finish(true)
      const cancel = () => finish(false)
      const key = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || from < 0) return
        e.preventDefault()
        e.stopPropagation()
        finish(false)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('blur', cancel)
      window.addEventListener('keydown', key, true)
      stop.current = () => {
        cancelAnimationFrame(frame)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', cancel)
        window.removeEventListener('blur', cancel)
        window.removeEventListener('keydown', key, true)
        stop.current = () => {}
      }
    },
    [axis, onMove, onDone],
  )

  const styleOf = (id: string): CSSProperties | undefined => {
    if (!drag) return undefined
    const x = drag.id === id ? drag.offset : drag.shifts[id]
    return x ? { transform: `${axis.move}(${x}px)` } : undefined
  }
  const slot: CSSProperties | null = drag && (direction === 'x' ? drag.slot : { top: drag.slot.left, height: drag.slot.width })
  return { rowRef, onPointerDown, styleOf, draggedId: drag?.id ?? null, slot }
}
