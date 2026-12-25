import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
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
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import type { Server, ServerStatus } from '@/store/servers'
import { serverHealth, type HealthKind } from './health'

const TONE: Record<HealthKind, string> = {
  checking: 'text-muted-foreground',
  online: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  offline: 'text-destructive',
}

// The shape changes with the state, so it does not rest on color alone.
const MARK: Record<HealthKind, string> = {
  checking: 'rounded-full bg-current opacity-40 animate-pulse',
  online: 'rounded-full bg-current',
  warning: 'bg-current [clip-path:polygon(50%_0,100%_100%,0_100%)]',
  offline: 'bg-current',
}

export function HealthLabel({ status, detailed }: { status: ServerStatus | undefined; detailed?: boolean }) {
  const health = serverHealth(status)
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5', TONE[health.kind])}
      title={detailed ? undefined : health.detail || undefined}
    >
      <span aria-hidden className={cn('size-2 shrink-0', MARK[health.kind])} />
      <span className={detailed ? 'min-w-0 break-words' : 'whitespace-nowrap'}>
        {(detailed && health.detail) || health.label}
      </span>
    </span>
  )
}

export function ViewHeader({ title, children, below }: { title: string; children?: ReactNode; below?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-3 border-b border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-sm font-semibold">{title}</h1>
        {children}
      </div>
      {below}
    </div>
  )
}

export function FilterInput({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="relative w-56 min-w-24 shrink">
      <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 w-full rounded border border-border bg-background pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-1 focus:ring-ring"
      />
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

export const selectClass =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50'

export function ServerPicker({
  servers,
  selected,
  onChange,
}: {
  servers: Server[]
  selected: string[]
  onChange: (ids: string[]) => void
}) {
  const all = servers.length > 0 && selected.length === servers.length
  return (
    <div className="max-h-56 overflow-y-auto rounded-md border border-border">
      <label className="flex cursor-pointer items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <Checkbox checked={all} onChange={() => onChange(all ? [] : servers.map((s) => s.id))} />
        All servers
      </label>
      {servers.map((s) => (
        <label
          key={s.id}
          className="flex cursor-pointer items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0 hover:bg-muted/50"
        >
          <Checkbox
            checked={selected.includes(s.id)}
            onChange={() =>
              onChange(selected.includes(s.id) ? selected.filter((id) => id !== s.id) : [...selected, s.id])
            }
          />
          <span className="truncate">{s.name}</span>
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
            className={destructive ? 'bg-destructive text-white hover:bg-destructive/90' : undefined}
            onClick={onConfirm}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
