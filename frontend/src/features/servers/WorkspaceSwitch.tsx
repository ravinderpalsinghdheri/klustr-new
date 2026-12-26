import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Database, Server, ShipWheel, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useUIStore, type Workspace } from '@/store/ui'

const OPTIONS: { id: Workspace; label: string; icon: LucideIcon }[] = [
  { id: 'cluster', label: 'Cluster', icon: ShipWheel },
  { id: 'servers', label: 'Servers', icon: Server },
  { id: 'databases', label: 'Databases', icon: Database },
]

// Every workspace has a header, and so a switch, of its own. The one that comes
// into view slides on from where the last one stood.
let shown: number | null = null

const WIDTH = 340

// Whether the header is too full for the labels. The cluster header is, with a
// long context name or in a small window.
function useCrowded(ref: RefObject<HTMLElement | null>): boolean {
  const [crowded, setCrowded] = useState(false)
  useLayoutEffect(() => {
    const header = ref.current?.closest('header')
    if (!header) return
    const measure = () => {
      if (!ref.current || header.clientWidth === 0) return
      const { paddingLeft, paddingRight } = getComputedStyle(header)
      // Counted as if the labels were there, so the answer does not depend on
      // the last one.
      let needed = WIDTH - ref.current.offsetWidth + parseFloat(paddingLeft) + parseFloat(paddingRight) + 8
      for (const side of header.children) needed += side.scrollWidth
      setCrowded(needed > header.clientWidth)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    for (const side of header.children) {
      observer.observe(side)
      for (const control of side.children) observer.observe(control)
    }
    measure()
    return () => observer.disconnect()
  }, [ref])
  return crowded
}

export function WorkspaceSwitch() {
  const workspace = useUIStore((s) => s.workspace)
  const setWorkspace = useUIStore((s) => s.setWorkspace)
  const thumb = useRef<HTMLSpanElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const crowded = useCrowded(group)
  const index = OPTIONS.findIndex((o) => o.id === workspace)

  useLayoutEffect(() => {
    // Null in a hidden workspace.
    if (!thumb.current?.offsetParent) return
    const from = shown
    shown = index
    if (from === null || from === index || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    thumb.current.animate(
      [{ transform: `translateX(${from * 100}%)` }, { transform: `translateX(${index * 100}%)` }],
      { duration: 200, easing: 'ease-out' },
    )
  }, [index])

  return (
    <div
      ref={group}
      role="group"
      aria-label="Workspace"
      style={{ width: crowded ? 126 : WIDTH }}
      className="relative grid h-[38px] shrink-0 grid-cols-3 rounded-[11px] border border-muted-foreground/30 bg-card p-px"
    >
      <span
        ref={thumb}
        aria-hidden
        className="absolute inset-y-px left-px w-[calc((100%-2px)/3)] rounded-[9px] bg-linear-to-b from-accent to-secondary shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_-1px_2px_rgb(0_0_0/0.15)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={workspace === id}
          title={label}
          onClick={() => setWorkspace(id)}
          className={cn(
            'relative flex items-center justify-center gap-2 rounded-[9px] text-xs font-medium outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring',
            workspace === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          <span className={cn(crowded && 'sr-only')}>{label}</span>
        </button>
      ))}
    </div>
  )
}
