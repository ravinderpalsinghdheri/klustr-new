import { useState, type ReactNode } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Field } from '@/features/_shared/DetailPrimitives'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { cn } from '@/lib/utils'
import { portKey, usePortChecks, type PortResult } from '@/store/portChecks'
import { HEALTH_DOT, HEALTH_TEXT, type HealthKind } from './health'
import { OptionSelect } from './OptionSelect'
import { SectionHeading } from './parts'
import { ServersTable, type Column } from './ServersTable'

const TIMEOUTS = [3, 5, 10, 15, 30].map((s) => ({ id: String(s), label: `${s} seconds` }))
export const DEFAULT_TIMEOUT = 5

const REASONS: Record<string, string> = {
  refused: 'Connection refused',
  timeout: 'Timed out',
  dns: 'DNS lookup failed',
  unreachable: 'No route to host',
}

const formatMillis = (millis: number) => (millis < 0 ? '—' : `${millis.toFixed(1)} ms`)

export function TimeoutSelect({ label, value, onChange, size }: { label: string; value: number; onChange: (value: number) => void; size?: 'sm' }) {
  return (
    <OptionSelect label={label} size={size} className={cn('w-32', size && 'text-xs text-foreground')} options={TIMEOUTS} value={String(value)} onChange={(v) => onChange(Number(v))} />
  )
}

export function Card({ title, note, actions, children }: { title: string; note: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-md border border-border bg-card/40">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
        <div className="min-w-64 flex-1">
          <SectionHeading>{title}</SectionHeading>
          <p className="mt-1 text-xs text-muted-foreground">{note}</p>
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

function State({ kind, children }: { kind: HealthKind; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-medium whitespace-nowrap', HEALTH_TEXT[kind])}>
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', HEALTH_DOT[kind])} />
      {children}
    </span>
  )
}

// What the last check of an address came to. extra goes above it.
export function CheckDetails({ host, port, extra }: { host: string; port: number; extra?: ReactNode }) {
  const key = portKey(host, port)
  const result = usePortChecks((s) => s.results[key])
  const running = usePortChecks((s) => !!s.running[key])
  if (running || !result) return null
  if (!result.check) {
    return (
      <div className="border-t border-border p-4">
        <ErrorBox message={result.error} />
      </div>
    )
  }
  const { check } = result
  const open = check.result === 'open'
  const label = open ? 'Connection Successful' : check.result === 'timeout' ? 'Connection Timeout' : 'Connection Failed'
  return (
    <div role="status" className="space-y-1.5 border-t border-border p-4">
      <SectionHeading className="mb-3">Check Details</SectionHeading>
      {extra}
      <Field label="Host / IP Address" mono>
        <span className="allow-select">
          {check.host}
          {check.address && check.address !== check.host && ` (${check.address})`}
        </span>
      </Field>
      <Field label="Port Number" mono>
        {check.port}
      </Field>
      <Field label="Connection Status">
        <State kind={open ? 'online' : 'offline'}>{label}</State>
        {check.message && <p className="text-xs text-muted-foreground">{check.message}</p>}
      </Field>
      <Field label="Response Time">{formatMillis(check.millis)}</Field>
      <Field label="Checked At">{new Date(check.checkedAt).toLocaleString()}</Field>
    </div>
  )
}

export type Target = {
  id: string
  host: string
  port: number
  // Why there is no address to check.
  problem?: string
  note?: string
}

function TargetStatus({ target, result, running }: { target: Target; result?: PortResult; running: boolean }) {
  if (target.problem) return <span className="text-muted-foreground">{target.problem}</span>
  if (running) return <State kind="checking">Checking…</State>
  if (!result) return <span className="whitespace-nowrap text-muted-foreground">Not checked</span>
  if (!result.check) return <State kind="offline">{result.error}</State>
  const { check } = result
  if (check.result === 'open') return <State kind="online">Reachable</State>
  return (
    <div title={check.message}>
      <State kind="offline">Unreachable</State>
      <div className="text-[11px] whitespace-nowrap text-muted-foreground">{REASONS[check.result]}</div>
    </div>
  )
}

export function StatusCard<T extends Target>({
  title,
  note,
  checkAll,
  targets,
  columns,
  checkedAtHeader,
  onRefresh,
  empty,
}: {
  title: string
  note: string
  checkAll: string
  targets: T[]
  // The columns between # and Port.
  columns: Column<T>[]
  checkedAtHeader: string
  onRefresh: () => Promise<unknown>
  empty: string
}) {
  const results = usePortChecks((s) => s.results)
  const running = usePortChecks((s) => s.running)
  const run = usePortChecks((s) => s.run)
  const [timeout, setTimeout] = useState(DEFAULT_TIMEOUT)
  const [checking, setChecking] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const resultOf = (t: Target) => results[portKey(t.host, t.port)]
  const usable = targets.filter((t) => !t.problem)
  const number = new Map(targets.map((t, i) => [t.id, i + 1]))

  const all: Column<T>[] = [
    { id: 'number', header: '#', cell: (t) => <span className="tabular-nums text-muted-foreground">{number.get(t.id)}</span>, className: 'w-10' },
    ...columns,
    { id: 'port', header: 'Port', sort: (t) => t.port, cell: (t) => <span className="font-mono text-xs">{t.port || '—'}</span> },
    {
      id: 'status',
      header: 'Status',
      sort: (t) => resultOf(t)?.check?.result ?? '',
      cell: (t) => (
        <>
          <TargetStatus target={t} result={resultOf(t)} running={!!running[portKey(t.host, t.port)]} />
          {t.note && <div className="text-[11px] text-muted-foreground">{t.note}</div>}
        </>
      ),
    },
    {
      id: 'time',
      header: 'Response Time',
      sort: (t) => resultOf(t)?.check?.millis ?? -1,
      cell: (t) => <span className="whitespace-nowrap tabular-nums">{formatMillis(resultOf(t)?.check?.millis ?? -1)}</span>,
    },
    {
      id: 'checked',
      header: checkedAtHeader,
      sort: (t) => resultOf(t)?.check?.checkedAt ?? '',
      cell: (t) => {
        const at = resultOf(t)?.check?.checkedAt
        return <span className="text-xs whitespace-nowrap text-muted-foreground">{at ? new Date(at).toLocaleString() : '—'}</span>
      },
    },
    {
      id: 'action',
      header: 'Action',
      cell: (t) => (
        <Button
          size="xs"
          variant="outline"
          disabled={!!t.problem || !!running[portKey(t.host, t.port)]}
          onClick={() => void run(t.host, t.port, timeout)}
        >
          Check Again
        </Button>
      ),
    },
  ]

  return (
    <Card
      title={title}
      note={note}
      actions={
        <>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            Timeout for all
            <TimeoutSelect label="Timeout for all" size="sm" value={timeout} onChange={setTimeout} />
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true)
              void onRefresh().finally(() => setRefreshing(false))
            }}
          >
            <RefreshCcw className={refreshing ? 'animate-spin' : undefined} />
            Refresh
          </Button>
          <Button
            size="sm"
            disabled={checking || usable.length === 0}
            onClick={() => {
              setChecking(true)
              void Promise.all(usable.map((t) => run(t.host, t.port, timeout))).finally(() => setChecking(false))
            }}
          >
            {checking && <Spinner />}
            {checkAll}
          </Button>
        </>
      }
    >
      <ServersTable label={title} columns={all} rows={targets} rowKey={(t) => t.id} empty={empty} />
    </Card>
  )
}
