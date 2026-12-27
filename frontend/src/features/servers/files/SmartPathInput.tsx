import { useEffect, useId, useRef, useState } from 'react'
import { Folder, LoaderCircle } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { MENU } from '../menuStyle'
import { commonStart, splitTyped, withoutLast, type Suggestion } from './typedPath'
import { usePathSuggestions } from './usePathSuggestions'

// Long enough for the second click of a double-click.
const DOUBLE = 220

// A path field that offers the real folders on that computer. base is where a
// relative path starts.
export function SmartPathInput({
  label, serverId, base, home, value, onChange, onGo, onEscape, enterGoes, onBlur, busy, invalid, autoSelect, className,
}: {
  label: string
  serverId: string
  base: string
  home: string
  value: string
  onChange: (text: string) => void
  // A path was settled on, by Enter or a double-click.
  onGo: (text: string) => void
  onEscape?: () => void
  // Says whether Enter does something here when no folder is highlighted.
  enterGoes: boolean
  onBlur: () => void
  busy?: boolean
  invalid?: boolean
  autoSelect?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const { items, more, problem, loading } = usePathSuggestions(serverId, value, base, home, open)
  const anchorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const click = useRef<{ timer: ReturnType<typeof setTimeout>; item: Suggestion } | null>(null)
  const listId = useId()
  useEffect(() => {
    if (autoSelect) inputRef.current?.select()
  }, [autoSelect])
  useEffect(() => () => clearTimeout(click.current?.timer), [])
  const visible = open && !busy
  const chosen = active >= 0 ? items[active] : undefined

  const fill = (text: string) => {
    setActive(-1)
    onChange(text)
    // The end of a long path is what goes on.
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (input) input.scrollLeft = input.scrollWidth
    })
  }
  const go = (text: string) => {
    setOpen(false)
    setActive(-1)
    onGo(text)
  }
  const complete = () => {
    const item = chosen ?? (items.length === 1 ? items[0] : undefined)
    if (item) return fill(item.text)
    const { head, tail } = splitTyped(value)
    const common = commonStart(items.map((i) => i.name))
    // After a whole name the list is that folder's, not what the name goes on to.
    if (more === 0 && items.every((i) => i.matched > 0) && common.length > tail.length) fill(head + common)
    else setActive(0)
  }

  return (
    <Popover open={visible} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div ref={anchorRef} className="relative min-w-0 flex-1">
          <Input
            ref={inputRef}
            autoFocus={autoSelect}
            role="combobox"
            aria-label={label}
            aria-expanded={visible}
            aria-controls={visible ? listId : undefined}
            aria-activedescendant={visible && chosen ? `${listId}-${active}` : undefined}
            aria-autocomplete="list"
            aria-invalid={invalid}
            value={value}
            readOnly={busy}
            onChange={(e) => {
              setActive(-1)
              setOpen(true)
              onChange(e.target.value)
            }}
            onBlur={(e) => {
              // Another window in front is not a click elsewhere: the path may be copied there.
              if (document.activeElement === e.target) return
              setOpen(false)
              onBlur()
            }}
            onKeyDown={(e) => {
              const input = e.currentTarget
              if (e.ctrlKey || e.altKey || e.metaKey) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!visible) setOpen(true)
                else if (items.length > 0) {
                  const step = e.key === 'ArrowDown' ? 1 : -1
                  setActive((i) => (i < 0 ? (step > 0 ? 0 : items.length - 1) : (i + step + items.length) % items.length))
                }
              } else if (e.key === 'Enter' && visible && chosen) go(chosen.text)
              else if (e.key === 'Enter' && enterGoes) go(value)
              else if (e.key === 'Escape' && visible) setOpen(false)
              else if (e.key === 'Escape' && onEscape) onEscape()
              else if (e.key === 'Tab' && !e.shiftKey && visible && items.length > 0) complete()
              else if (e.key === 'Backspace' && !busy && input.selectionStart === value.length && input.selectionEnd === value.length && withoutLast(value) !== null) {
                setOpen(true)
                fill(withoutLast(value)!)
              } else return
              e.preventDefault()
              e.stopPropagation()
            }}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className={className}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className={cn(MENU, 'block max-w-none overflow-hidden p-0 text-xs')}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        // Escape is the field's: here it would close the dialog around it next.
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
        }}
        onMouseDown={(e) => e.preventDefault()}
        // A dialog behind it holds the page's scrolling.
        onWheel={(e) => e.stopPropagation()}
      >
        {items.length > 0 && (
          <div
            id={listId}
            role="listbox"
            aria-label={`${label} suggestions`}
            className="max-h-60 overflow-y-auto p-1"
            onClick={(e) => {
              const row = (e.target as HTMLElement).closest<HTMLElement>('[data-index]')
              if (click.current) {
                // The second click counts for the row of the first.
                const { timer, item } = click.current
                clearTimeout(timer)
                click.current = null
                return go(item.text)
              }
              const item = row && items[Number(row.dataset.index)]
              if (!item) return
              const timer = setTimeout(() => {
                click.current = null
                fill(item.text)
              }, DOUBLE)
              click.current = { timer, item }
            }}
          >
            {items.map((item, i) => (
              <div
                key={item.path}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === active}
                title={item.path}
                ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                className={cn(
                  'flex cursor-default items-center gap-2 rounded-md px-1.5 py-1 select-none hover:bg-muted',
                  i === active && 'bg-primary/20 text-foreground hover:bg-primary/20',
                )}
              >
                <Folder className="size-3.5 shrink-0 text-primary" aria-hidden />
                <span className="truncate whitespace-pre">
                  {item.matched > 0 && <span className="font-semibold text-primary">{item.name.slice(0, item.matched)}</span>}
                  {item.name.slice(item.matched)}
                </span>
              </div>
            ))}
          </div>
        )}
        {(loading || problem || more > 0 || items.length === 0) && (
          <p role="status" className={cn('flex items-center gap-2 px-2.5 py-1.5 text-muted-foreground', items.length > 0 && 'border-t border-border')}>
            {loading && <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden />}
            <span className="min-w-0 break-words">
              {loading ? 'Looking for folders…' : problem ? problem : more > 0 ? `${more} more, type to narrow down` : 'No matching folders found'}
            </span>
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
