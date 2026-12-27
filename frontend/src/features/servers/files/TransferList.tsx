import { useState } from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Pause, Play, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { isActive, isFinished, useServerFiles, type Transfer } from '@/store/serverFiles'
import { useServersStore } from '@/store/servers'
import { formatBytes, HEALTH_TEXT, isReachable } from '../health'
import { formatLeft, placeKind, plural } from './fileInfo'
import { renamed, transferTitle } from './transferText'

async function retry(t: Transfer) {
  try {
    // What broke the transfer is usually the connection.
    for (const id of new Set([t.request.fromId, t.request.toId])) {
      const servers = useServersStore.getState()
      if (placeKind(id) !== 'server' || isReachable(servers.status[id])) continue
      if (!isReachable(await servers.connect(id))) {
        throw new Error(`${servers.servers.find((s) => s.id === id)?.name ?? 'The server'} is not connected`)
      }
    }
    await api.retryServerTransfer(t.id)
  } catch (e) {
    toast.error('The transfer was not started again', { description: e instanceof Error ? e.message : String(e) })
  }
}

async function remove(t: Transfer) {
  await api.removeServerTransfer(t.id).catch(() => {})
  useServerFiles.getState().dropTransfer(t.id)
}

export function TransferList() {
  const transfers = useServerFiles((s) => s.transfers)
  const [open, setOpen] = useState(true)
  if (transfers.length === 0) return null
  const running = transfers.filter(isActive).length
  return (
    <section aria-label="Transfers" className="shrink-0 border-t border-border">
      <div className="flex h-9 items-center gap-2 px-4 text-xs">
        <button type="button" className="flex items-center gap-1 font-medium" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          Transfers
        </button>
        <span className="text-muted-foreground">{running > 0 ? `${running} running` : 'None running'}</span>
        {transfers.some(isFinished) && (
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => transfers.filter(isFinished).forEach((t) => void remove(t))}>
            Clear finished
          </Button>
        )}
      </div>
      {open && (
        <ul className="max-h-44 overflow-y-auto border-t border-border">
          {transfers.map((t) => <TransferRow key={t.id} transfer={t} />)}
        </ul>
      )}
    </section>
  )
}

const STATE: Record<string, string> = { waiting: 'Waiting', paused: 'Paused', succeeded: 'Done', failed: 'Failed', cancelled: 'Cancelled' }

function PartRow({ part: p, transfer: t }: { part: NonNullable<Transfer['parts']>[number]; transfer: Transfer }) {
  const whole = p.totalItems > 0 && p.doneItems >= p.totalItems
  const state = p.error
    ? 'Failed'
    : t.state === 'succeeded' || (whole && !t.counting)
      ? p.skippedItems > 0 && p.skippedItems >= p.totalItems ? 'Skipped' : 'Done'
      : p.doneBytes > 0 && p.totalBytes > 0 ? `${Math.min(99, Math.floor((p.doneBytes / p.totalBytes) * 100))}%` : STATE[isActive(t) ? 'waiting' : t.state]
  return (
    <li className="flex items-baseline gap-2 py-0.5">
      <span className="truncate" title={p.name}>{renamed(p.name, t.request.as)}</span>
      {p.error && <span className="truncate text-destructive" title={p.error}>{p.error}</span>}
      <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{formatBytes(p.doneBytes)} of {formatBytes(p.totalBytes)}</span>
      <span className={cn('w-16 shrink-0 text-right tabular-nums', state === 'Failed' && HEALTH_TEXT.offline, state === 'Done' && HEALTH_TEXT.online)}>{state}</span>
    </li>
  )
}

function TransferRow({ transfer: t }: { transfer: Transfer }) {
  const [open, setOpen] = useState(false)
  const parts = t.parts ?? []
  const deleting = t.kind === 'delete'
  const line = t.error || t.current || t.problems[0] || t.note
  const running = t.state === 'running'
  const known = t.totalBytes > 0 ? t.doneBytes / t.totalBytes : t.totalItems > 0 ? t.doneItems / t.totalItems : 0
  // Rounding must not claim it is finished before it is.
  const percent = t.state === 'succeeded' ? 100 : Math.min(99, Math.floor(known * 100))
  const facts = deleting
    ? [plural(t.doneItems) + ' deleted']
    : t.counting
      ? [`Counting, ${plural(t.totalItems)} so far`]
      : [
          `${formatBytes(t.doneBytes)} of ${formatBytes(t.totalBytes)}`,
          t.totalItems > 1 && `${t.doneItems} of ${plural(t.totalItems)}`,
          t.skippedItems > 0 && `${t.skippedItems} skipped`,
          running && t.bytesPerSecond > 0 && `${formatBytes(t.bytesPerSecond)}/s`,
          running && (t.kind === 'copy' || known > 0.01) && formatLeft(t.secondsLeft),
        ].filter(Boolean)
  return (
    <li className="flex items-center gap-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          {parts.length > 0 && (
            <button type="button" className="shrink-0 self-center" aria-expanded={open} aria-label={`Items of ${transferTitle(t)}`} onClick={() => setOpen(!open)}>
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          )}
          <span className="truncate font-medium">{transferTitle(t)}</span>
          <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{facts.join(' · ')}</span>
          <span
            className={cn(
              'w-16 shrink-0 text-right tabular-nums',
              t.state === 'failed' && HEALTH_TEXT.offline,
              t.state === 'succeeded' && HEALTH_TEXT.online,
            )}
          >
            {running ? (deleting || t.counting ? 'Working' : `${percent}%`) : STATE[t.state]}
          </span>
        </div>
        {!deleting && (
          <div
            role="progressbar"
            aria-label={transferTitle(t)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="mt-1 h-1 overflow-hidden rounded-full bg-muted"
          >
            <div className={cn('h-full rounded-full bg-primary', t.state === 'failed' && 'bg-destructive')} style={{ width: `${percent}%` }} />
          </div>
        )}
        {line && (
          <div
            className={cn('mt-0.5 truncate text-[11px]', t.error ? 'text-destructive' : 'font-mono text-muted-foreground')}
            title={[t.note, ...t.problems].filter(Boolean).join('\n') || undefined}
          >
            {line}
          </div>
        )}
        {open && (
          <ul aria-label="Items" className="mt-1 max-h-24 overflow-y-auto border-l border-border pl-3 text-[11px]">
            {parts.map((p) => <PartRow key={p.name} part={p} transfer={t} />)}
          </ul>
        )}
      </div>
      {isActive(t) && t.kind === 'copy' && (
        <Button variant="outline" size="xs" onClick={() => void api.pauseServerTransfer(t.id).catch((e) => toast.error(String(e)))}>
          <Pause />
          Pause
        </Button>
      )}
      {t.state === 'paused' && (
        <Button variant="outline" size="xs" onClick={() => void retry(t)}>
          <Play />
          Resume
        </Button>
      )}
      {(t.state === 'failed' || t.state === 'cancelled') && (
        <Button variant="outline" size="xs" onClick={() => void retry(t)}>
          <RotateCcw />
          Retry
        </Button>
      )}
      {!isFinished(t) ? (
        <Button
          variant="outline"
          size="xs"
          onClick={() => void api.cancelServerTransfer(t.id).catch((e) => toast.error(String(e)))}
        >
          Cancel
        </Button>
      ) : (
        <Button variant="ghost" size="icon-xs" aria-label={`Remove ${transferTitle(t)} from the list`} onClick={() => void remove(t)}>
          <X />
        </Button>
      )}
    </li>
  )
}
