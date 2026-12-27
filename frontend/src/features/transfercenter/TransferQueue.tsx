import { useState } from 'react'
import { ArrowRight, ChevronDown, ChevronRight, ChevronUp, Lock, Pause, Play, RotateCcw, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatBytes, HEALTH_TEXT } from '@/features/servers/health'
import { formatLeft, plural } from '@/features/servers/files/fileInfo'
import { remove, retry, STATE } from '@/features/servers/files/transferActions'
import { PartRow } from '@/features/servers/files/TransferList'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { isActive, isFinished, useServerFiles, type Transfer } from '@/store/serverFiles'
import { useUIStore } from '@/store/ui'
import { checkOf, direction, filterOf, took, whatOf, type QueueFilter } from './queue'
import { MAX_AT_ONCE, useCenterStore } from './store'

const FILTERS: { id: QueueFilter | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'running', label: 'Running' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
]
const AT_ONCE = Array.from({ length: MAX_AT_ONCE }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }))
const GRID = 'grid grid-cols-[minmax(8rem,1.2fr)_minmax(12rem,2.4fr)_7rem_8rem_5.5rem_5rem_6.5rem_7.5rem] items-center gap-x-3 px-4'

export function TransferQueue() {
  const transfers = useServerFiles((s) => s.transfers)
  const atOnce = useCenterStore((s) => s.atOnce)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [open, setOpen] = useState(true)
  const [filter, setFilter] = useState<QueueFilter | 'all'>('all')
  const shown = filter === 'all' ? transfers : transfers.filter((t) => filterOf(t) === filter)
  return (
    <section aria-label="Transfer queue" className="shrink-0 border-t border-border text-xs">
      <div className="flex h-10 items-center gap-2 px-4">
        <button type="button" className="flex items-center gap-1 font-medium" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          Transfer Queue
        </button>
        <div role="group" aria-label="Show" className="flex items-center gap-0.5">
          {FILTERS.map(({ id, label }) => (
            <Button key={id} size="xs" variant="ghost" aria-pressed={filter === id} className={filter === id ? 'bg-accent text-foreground' : 'text-muted-foreground'} onClick={() => setFilter(id)}>
              {label} <span className="tabular-nums">{id === 'all' ? transfers.length : transfers.filter((t) => filterOf(t) === id).length}</span>
            </Button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2 text-muted-foreground">
          {readOnly && (
            <span className="inline-flex items-center gap-1" title="Servers cannot be changed. Downloads still work.">
              <Lock className="size-3.5" aria-hidden />
              Read-only
            </span>
          )}
          {transfers.some(isFinished) && (
            <Button variant="ghost" size="xs" onClick={() => transfers.filter(isFinished).forEach((t) => void remove(t))}>
              Clear finished
            </Button>
          )}
          <span>At the same time</span>
          <OptionSelect label="Transfers at the same time" size="sm" className="text-xs" options={AT_ONCE} value={String(atOnce)} onChange={(n) => useCenterStore.getState().setAtOnce(Number(n))} />
        </div>
      </div>
      {open && (
        <div role="table" aria-label="Transfers" className="h-44 overflow-auto border-t border-border">
          <div role="row" className={cn(GRID, 'sticky top-0 z-10 h-7 min-w-[67rem] border-b border-border bg-background text-muted-foreground')}>
            {['Name', 'From and to', 'Direction', 'Size', 'Progress', 'Speed', 'Time', ''].map((label) => <span key={label} role="columnheader">{label}</span>)}
          </div>
          {shown.map((t) => <QueueRow key={t.id} transfer={t} />)}
          {shown.length === 0 && (
            <p className="py-6 text-center text-muted-foreground">
              {transfers.length === 0 ? 'Select files and copy them to the other panel.' : 'No transfers here.'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

function QueueRow({ transfer: t }: { transfer: Transfer }) {
  const [open, setOpen] = useState(false)
  const parts = t.parts ?? []
  const running = t.state === 'running'
  const known = t.totalBytes > 0 ? t.doneBytes / t.totalBytes : t.totalItems > 0 ? t.doneItems / t.totalItems : 0
  // Rounding must not claim it is finished before it is.
  const percent = t.state === 'succeeded' ? 100 : Math.min(99, Math.floor(known * 100))
  const { from, to } = direction(t)
  const check = checkOf(t)
  const name = whatOf(t)
  const line = t.error || (running && t.current !== name && t.current) || t.problems[0] || t.note
  const fail = (e: unknown) => void toast.error(String(e))
  return (
    <div role="row" className="min-w-[67rem] border-b border-border py-1.5 last:border-b-0">
      <div className={GRID}>
        <span role="cell" className="flex min-w-0 items-center gap-1 font-medium">
          {parts.length > 0 && (
            <button type="button" className="shrink-0" aria-expanded={open} aria-label={`Items of ${name}`} onClick={() => setOpen(!open)}>
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          )}
          <span className="truncate" title={t.request.names.join('\n')}>{name}</span>
        </span>
        <span role="cell" className="flex min-w-0 items-center gap-1.5">
          <Folder name={t.fromName} path={t.request.fromDir} />
          {t.request.toDir && (
            <>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="to" />
              <Folder name={t.toName || t.fromName} path={t.request.toDir} />
            </>
          )}
        </span>
        <span role="cell" className="text-muted-foreground" title={from === 'Server' && to === 'Server' ? 'Read from one server and written to the other through this computer. Both ways are encrypted, and nothing is saved here.' : undefined}>
          {to ? `${from} → ${to}` : from}
        </span>
        <span role="cell" className="text-muted-foreground tabular-nums">
          {t.kind === 'delete' ? plural(t.doneItems) : t.counting ? 'Counting' : t.totalBytes === t.doneBytes ? formatBytes(t.totalBytes) : `${formatBytes(t.doneBytes)} / ${formatBytes(t.totalBytes)}`}
        </span>
        <span role="cell">
          <span className={cn('tabular-nums', t.state === 'failed' && HEALTH_TEXT.offline, t.state === 'succeeded' && HEALTH_TEXT.online)}>
            {running ? (t.kind === 'delete' || t.counting ? 'Working' : `${percent}%`) : STATE[t.state]}
          </span>
          {t.kind !== 'delete' && (
            <span role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
              <span className={cn('block h-full rounded-full bg-primary', t.state === 'failed' && 'bg-destructive')} style={{ width: `${percent}%` }} />
            </span>
          )}
        </span>
        <span role="cell" className="text-muted-foreground tabular-nums">{running && t.bytesPerSecond > 0 ? `${formatBytes(t.bytesPerSecond)}/s` : '–'}</span>
        <span role="cell" className="text-muted-foreground tabular-nums">{running ? (t.counting ? '–' : formatLeft(t.secondsLeft) || '–') : took(t)}</span>
        <span role="cell" className="flex items-center justify-end gap-1">
          {isActive(t) && t.kind === 'copy' && <Act icon={Pause} label={`Pause ${name}`} onClick={() => void api.pauseServerTransfer(t.id).catch(fail)} />}
          {t.state === 'paused' && <Act icon={Play} label={`Resume ${name}`} onClick={() => void retry(t)} />}
          {(t.state === 'failed' || t.state === 'cancelled') && <Act icon={RotateCcw} label={`Retry ${name}`} onClick={() => void retry(t)} />}
          {isFinished(t) ? (
            <Act icon={X} label={`Remove ${name} from the list`} onClick={() => void remove(t)} />
          ) : (
            <Button variant="outline" size="xs" onClick={() => void api.cancelServerTransfer(t.id).catch(fail)}>Cancel</Button>
          )}
        </span>
      </div>
      {(line || check || t.skippedItems > 0) && (
        <p className="mt-0.5 flex min-w-0 items-center gap-3 px-4 text-[11px] text-muted-foreground">
          {check && (
            <span className={cn('inline-flex shrink-0 items-center gap-1', check.whole && HEALTH_TEXT.online)} title={check.why}>
              {check.whole && <ShieldCheck className="size-3" aria-hidden />}
              {check.text}
            </span>
          )}
          {t.skippedItems > 0 && <span className="shrink-0">{plural(t.skippedItems)} skipped</span>}
          {line && <span className={cn('truncate', t.error && 'text-destructive')} title={[t.note, ...t.problems].filter(Boolean).join('\n') || undefined}>{line}</span>}
        </p>
      )}
      {open && (
        <ul aria-label="Items" className="mx-4 mt-1 max-h-24 overflow-y-auto border-l border-border pl-3 text-[11px]">
          {parts.map((p) => <PartRow key={p.name} part={p} transfer={t} />)}
        </ul>
      )}
    </div>
  )
}

function Folder({ name, path }: { name: string; path: string }) {
  return (
    <span className="min-w-0 flex-1 truncate" title={`${name}: ${path}`}>
      {name} <span className="font-mono text-[11px] text-muted-foreground">{path}</span>
    </span>
  )
}

function Act({ icon: Icon, label, onClick }: { icon: typeof X; label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={onClick}>
      <Icon />
    </Button>
  )
}
