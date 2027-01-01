import type { ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import type { Server, ServerStatus } from '@/store/servers'
import { HEALTH_DOT, HEALTH_TEXT, type StatusFilter } from './health'
import { useShownHealth } from './shownHealth'

export function HealthLabel({ status, detailed }: { status: ServerStatus | undefined; detailed?: boolean }) {
  const health = useShownHealth(status)
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5', HEALTH_TEXT[health.kind])}
      title={detailed ? undefined : health.detail || undefined}
    >
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', HEALTH_DOT[health.kind], !status && health.label === 'Not checked' && 'animate-none')} />
      <span className={detailed ? 'min-w-0 break-words' : 'whitespace-nowrap'}>
        {(detailed && health.detail) || health.label}
      </span>
    </span>
  )
}

// In the colour of the text around it.
export function StatusDot({ className }: { className?: string }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full bg-current ring-3 ring-current/20', className)} />
}

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'online', label: 'Online' },
  { id: 'warning', label: 'Warning' },
  { id: 'offline', label: 'Offline' },
] as const

export function StatusFilters({
  value,
  counts,
  onChange,
}: {
  value: StatusFilter
  counts: Record<StatusFilter, number>
  onChange: (value: StatusFilter) => void
}) {
  return (
    <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1">
      {FILTERS.map(({ id, label }) => (
        <Button
          key={id}
          size="lg"
          variant="ghost"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={cn('gap-2 px-3.5 text-muted-foreground', value === id && 'border-input bg-secondary text-foreground hover:bg-secondary dark:hover:bg-secondary')}
        >
          {id !== 'all' && <StatusDot className={cn('size-[7px]', HEALTH_TEXT[id])} />}
          {label} <span className="font-normal text-muted-foreground tabular-nums">{counts[id]}</span>
        </Button>
      ))}
    </div>
  )
}

// The toolbar of a list: what it shows on the left, its controls on the right.
export function ViewHeader({
  title,
  count,
  children,
  below,
}: {
  title: string
  count: string
  children?: ReactNode
  below?: ReactNode
}) {
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        <h1 className="sr-only">{title}</h1>
        <span className="mr-auto flex min-h-7 items-center">{count}</span>
        {children}
      </div>
      {below && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
          {below}
        </div>
      )}
    </>
  )
}

export function SectionHeading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h2 className={cn('text-[11px] font-semibold uppercase tracking-wider text-muted-foreground', className)}>
      {children}
    </h2>
  )
}

export function FilterInput({
  value,
  onChange,
  placeholder,
  large,
  className,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  large?: boolean
  className?: string
}) {
  return (
    <div className={cn('relative min-w-24 shrink @max-xl:flex-1', large ? 'w-60' : 'w-64', className)}>
      <Search
        className={cn('pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground/70', large ? 'left-3 size-4 text-muted-foreground' : 'left-2 size-3.5')}
      />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          if (value) onChange('')
          else e.currentTarget.blur()
        }}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn(
          'h-7 w-full rounded border border-border bg-background pl-7 pr-7 text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-1 focus:ring-ring',
          large && 'h-9 rounded-lg bg-[color-mix(in_oklch,var(--sidebar),var(--background))] pl-10 text-sm placeholder:text-muted-foreground',
        )}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear filter"
          onClick={() => onChange('')}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  )
}

export function LabeledField({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
    </label>
  )
}

export function ServerPicker({
  servers,
  selected,
  onChange,
  assigned = [],
}: {
  servers: Server[]
  selected: string[]
  // Shown as chosen already, and not for changing here.
  assigned?: string[]
  onChange: (ids: string[]) => void
}) {
  const free = servers.filter((s) => !assigned.includes(s.id))
  const all = free.every((s) => selected.includes(s.id))
  return (
    <div className="max-h-56 overflow-y-auto rounded-md border border-border">
      <label className="flex cursor-pointer items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <Checkbox checked={all} disabled={free.length === 0} onChange={() => onChange(all ? [] : free.map((s) => s.id))} />
        All servers
      </label>
      {servers.map((s) => (
        <label
          key={s.id}
          className="flex cursor-pointer items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0 hover:bg-muted/50"
        >
          <Checkbox
            checked={selected.includes(s.id) || assigned.includes(s.id)}
            disabled={assigned.includes(s.id)}
            onChange={() =>
              onChange(selected.includes(s.id) ? selected.filter((id) => id !== s.id) : [...selected, s.id])
            }
          />
          <span className="truncate">{s.name}</span>
          {assigned.includes(s.id) && <span className="shrink-0 text-xs text-muted-foreground">Already in the group</span>}
          <span className="ml-auto truncate font-mono text-xs text-muted-foreground">{s.host}</span>
        </label>
      ))}
    </div>
  )
}

export function ConfirmDialog({
  title,
  children,
  action,
  destructive,
  onConfirm,
  onClose,
}: {
  title: string
  children: ReactNode
  action: string
  destructive?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? 'destructive' : 'default'}
            onClick={onConfirm}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
