import { UsageBar } from '@/features/_shared/UsageBar'
import type { Server, ServerStatus, UpdatesState } from '@/store/servers'
import { cn } from '@/lib/utils'
import { HEALTH_TEXT, percentLabel, updateCount } from './health'

export type Row = { server: Server; status: ServerStatus | undefined; updates: UpdatesState | undefined }

export function Percent({ value, warnAt }: { value: number | undefined; warnAt: number }) {
  if (value === undefined || value < 0) return <span className="text-muted-foreground">{percentLabel(value)}</span>
  return (
    <div className="flex w-12 flex-col gap-1">
      <span className={cn('text-xs leading-none tabular-nums', value >= warnAt && `font-semibold ${HEALTH_TEXT.warning}`)}>
        {percentLabel(value)}
      </span>
      <UsageBar percent={value} />
    </div>
  )
}

export function UpdatesCell({ status, updates }: Row) {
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
