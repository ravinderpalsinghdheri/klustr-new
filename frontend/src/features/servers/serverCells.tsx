import { CopyButton } from '@/features/_shared/Copyable'
import { UsageBar } from '@/features/_shared/UsageBar'
import { cn } from '@/lib/utils'
import type { Server, ServerStatus, UpdatesState } from '@/store/servers'
import { HEALTH_TEXT, updateCount } from './health'
import type { Total } from './overview'
import { HealthLabel } from './parts'
import { needsSignIn, NO_SIGN_IN } from './signIn'

export type Row = { server: Server; status: ServerStatus | undefined; updates: UpdatesState | undefined; group: string }

// The address is here unless it has a column of its own.
export function ServerCell({ server, status, showAddress }: Pick<Row, 'server' | 'status'> & { showAddress: boolean }) {
  return (
    <div className="min-w-0">
      <div className="truncate font-medium">{server.name}</div>
      <div className="flex items-center gap-2 text-[11px] whitespace-nowrap">
        <HealthLabel status={status} />
        {showAddress && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="truncate font-mono text-muted-foreground">{server.host}</span>
            <CopyButton
              value={server.host}
              ariaLabel={`Copy IP of ${server.name}`}
              title="Copy IP"
              // Never makes the row taller than its text.
              className="-my-1 shrink-0 opacity-50 transition-opacity in-[tr:hover]:opacity-100 focus-visible:opacity-100"
            />
          </span>
        )}
      </div>
      {needsSignIn(server) && <div className={cn('truncate text-[11px]', HEALTH_TEXT.warning)}>{NO_SIGN_IN}</div>}
    </div>
  )
}

// One resource of a server: how full it is, and of how much.
export function UsageCell({
  total,
  format,
  unit = '',
  warning,
}: {
  total: Total | null
  format: (n: number) => string
  unit?: string
  // Why it counts as a warning, when it does.
  warning?: string
}) {
  if (!total) return <span className="text-muted-foreground">—</span>
  return (
    <div className="w-full max-w-52 min-w-32" title={warning}>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs leading-none tabular-nums">
        <span className={warning ? `font-semibold ${HEALTH_TEXT.warning}` : undefined}>{total.percent}%</span>
        <span className="text-[11px] whitespace-nowrap text-muted-foreground">
          {format(total.used)} / {format(total.total)}
          {unit}
        </span>
      </div>
      <UsageBar percent={total.percent} />
    </div>
  )
}

export function UpdatesCell({ status, updates }: Pick<Row, 'status' | 'updates'>) {
  const count = updateCount(updates)
  if (count > 0) return <span className="tabular-nums">{count}</span>
  if (updates?.data?.manager) return <span className="text-muted-foreground">Current</span>
  return (
    <span className="text-muted-foreground">
      {status?.state === 'online' && !updates?.data && !updates?.error ? 'Checking…' : 'Unknown'}
    </span>
  )
}

export function Text({ value }: { value: string }) {
  return (
    <div className="max-w-48 truncate" title={value || undefined}>
      {value || '–'}
    </div>
  )
}
