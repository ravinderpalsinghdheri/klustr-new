import { CopyButton } from '@/features/_shared/Copyable'
import { UsageBar } from '@/features/_shared/UsageBar'
import { cn } from '@/lib/utils'
import { useServersStore, type Server, type ServerStatus, type UpdatesState } from '@/store/servers'
import { formatReadTime, HEALTH_TEXT, updateCount } from './health'
import type { Total } from './overview'
import { StatusDot } from './parts'
import { useShownHealth } from './shownHealth'
import { needsSignIn, NO_SIGN_IN } from './signIn'

export type Row = {
  server: Server
  status: ServerStatus | undefined
  // The figures to show. They are stale while the server gives no newer ones.
  reading: ServerStatus | undefined
  stale: boolean
  lastRead: string | undefined
  updates: UpdatesState | undefined
  group: string
  environment: string
}

// The address is here unless it has a column of its own.
export function ServerCell({ server, status, stale, lastRead, showAddress }: Row & { showAddress: boolean }) {
  const health = useShownHealth(status)
  const online = health.kind === 'online'
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2.5">
        <StatusDot className={cn('size-[7px]', HEALTH_TEXT[health.kind])} />
        <span className="truncate font-medium">{server.name}</span>
      </div>
      <div className="flex items-center gap-2 pl-[17px] text-xs whitespace-nowrap">
        <span className={online ? 'sr-only' : HEALTH_TEXT[health.kind]} title={health.detail || undefined}>
          {health.label}
        </span>
        {stale && (
          <span className="text-muted-foreground" title={`The figures of this row were read ${formatReadTime(lastRead)}`}>
            Stale
          </span>
        )}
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
  stale,
}: {
  total: Total | null
  format: (n: number) => string
  unit?: string
  // Why it counts as a warning, when it does.
  warning?: string
  stale?: boolean
}) {
  if (!total) return <span className="text-muted-foreground">—</span>
  const amount = `${format(total.used)} of ${format(total.total)}${unit} used`
  return (
    <div
      className={cn('flex min-w-24 items-center gap-2', stale && 'opacity-50')}
      title={[warning, amount, stale && 'Stale, not read since'].filter(Boolean).join('\n')}
    >
      <div className="w-full max-w-24 min-w-12">
        <UsageBar percent={total.percent} className="h-1.5" fill={warning ? 'bg-amber-500' : 'bg-primary'} />
      </div>
      <span className={cn('w-9 shrink-0 text-[13px] tabular-nums', warning && `font-semibold ${HEALTH_TEXT.warning}`)}>{total.percent}%</span>
    </div>
  )
}

export function UpdatesCell({ server, status, updates }: Pick<Row, 'server' | 'status' | 'updates'>) {
  const count = updateCount(updates)
  if (count > 0)
    return (
      <button
        type="button"
        aria-label={`Show the ${count} update${count === 1 ? '' : 's'} of ${server.name}`}
        title="Show these updates"
        onClick={(e) => {
          e.stopPropagation()
          useServersStore.getState().openUpdates(server.id)
        }}
        className="-mx-1.5 rounded px-1.5 py-0.5 font-medium text-primary tabular-nums underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        {count}
      </button>
    )
  if (updates?.data?.manager) return <span className="text-muted-foreground">Current</span>
  return (
    <span className="text-muted-foreground">
      {status?.state === 'online' && !updates?.data && !updates?.error ? 'Checking…' : 'Unknown'}
    </span>
  )
}

export function Text({ value, muted }: { value: string; muted?: boolean }) {
  return (
    <div className={cn('max-w-40 truncate', muted && 'text-muted-foreground')} title={value || undefined}>
      {value || '–'}
    </div>
  )
}
