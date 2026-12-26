import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { CHOSEN, MENU } from './menuStyle'

// The one dropdown of the Servers workspace.
export function OptionSelect({
  label,
  options,
  value,
  placeholder,
  onChange,
  disabled,
  size,
  className,
}: {
  label: string
  options: { id: string; label: string }[]
  value: string
  placeholder?: string
  onChange: (value: string) => void
  disabled?: boolean
  size?: 'sm'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  // The menu would start from its first entry, or from none.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() =>
      menuRef.current?.querySelector<HTMLElement>('[data-state=checked]')?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [open])
  const current = options.find((o) => o.id === value)?.label
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={size}
          aria-label={`${label}: ${current ?? placeholder ?? ''}`}
          disabled={disabled}
          className={cn('justify-between', size === 'sm' && 'text-xs', className)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp') return
            e.preventDefault()
            setOpen(true)
          }}
        >
          <span className="truncate">{current ?? <span className="text-muted-foreground">{placeholder}</span>}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent ref={menuRef} align="start" className={MENU}>
        <DropdownMenuRadioGroup value={value} onValueChange={(id) => id !== value && onChange(id)}>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.id} value={o.id} className={cn(o.id === value && `${CHOSEN} focus:bg-primary/30`)}>
              <span className="truncate">{o.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
