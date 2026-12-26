import type { Server, ServerStatus, UpdatesState } from '@/store/servers'
import { percentLabel, updateCount } from './health'

export type Row = { server: Server; status: ServerStatus | undefined; updates: UpdatesState | undefined }

export function Percent({ value, warnAt }: { value: number | undefined; warnAt: number }) {
  return (
    <span
      className={
        value !== undefined && value >= warnAt
          ? 'font-semibold tabular-nums text-amber-600 dark:text-amber-400'
          : 'tabular-nums'
      }
    >
      {percentLabel(value)}
    </span>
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
