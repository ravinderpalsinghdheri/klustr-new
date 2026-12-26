import { useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { CHOSEN, MENU } from './menuStyle'

// A text field that takes any value and offers the known ones in the same menu
// OptionSelect shows. The keys stay with the field.
export function SuggestInput({
  label,
  options,
  value,
  placeholder,
  onChange,
  disabled,
}: {
  label: string
  options: string[]
  value: string
  placeholder?: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  // Only what is typed since the menu opened narrows it down.
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(-1)
  const anchorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const q = value.trim().toLowerCase()
  const shown = typed && q ? options.filter((o) => o.toLowerCase().includes(q)) : options
  const visible = open && shown.length > 0

  const show = () => {
    setTyped(false)
    setActive(options.indexOf(value))
    setOpen(true)
  }
  const pick = (option: string) => {
    onChange(option)
    setOpen(false)
  }
  return (
    <Popover open={visible} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div ref={anchorRef} className="relative">
          <Input
            ref={inputRef}
            role="combobox"
            aria-label={label}
            aria-expanded={visible}
            aria-controls={visible ? listId : undefined}
            aria-activedescendant={visible && active >= 0 ? `${listId}-${active}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            className={options.length > 0 ? 'pr-8' : undefined}
            onChange={(e) => {
              onChange(e.target.value)
              setTyped(true)
              setActive(-1)
              setOpen(true)
            }}
            onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                if (!visible) return show()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setActive((i) => (i < 0 ? (step > 0 ? 0 : shown.length - 1) : (i + step + shown.length) % shown.length))
              } else if (e.key === 'Enter' && visible && active >= 0) {
                e.preventDefault()
                pick(shown[active])
              }
            }}
          />
          {options.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Show ${label.toLowerCase()} options`}
              disabled={disabled}
              className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-foreground disabled:opacity-50"
              // Keeps the focus, and with it the menu, on the field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                // The field sits in a label, which would click it again.
                e.preventDefault()
                inputRef.current?.focus()
                if (visible) setOpen(false)
                else show()
              }}
            >
              <ChevronDown className="size-4" />
            </button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        id={listId}
        role="listbox"
        aria-label={label}
        align="start"
        className={cn(MENU, 'block overflow-y-auto p-1')}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
        }}
        onMouseDown={(e) => e.preventDefault()}
      >
        {shown.map((option, i) => (
          <div
            key={option}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={option === value}
            ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
            onMouseMove={() => active !== i && setActive(i)}
            onClick={() => pick(option)}
            className={cn(
              'relative flex cursor-default items-center rounded-md py-1 pr-8 pl-1.5 text-sm select-none',
              i === active && 'bg-accent text-accent-foreground',
              option === value && CHOSEN,
              option === value && i === active && 'bg-primary/30',
            )}
          >
            <span className="truncate">{option}</span>
            {option === value && <Check className="absolute right-2 size-4" />}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )
}
