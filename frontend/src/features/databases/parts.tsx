import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleHelp, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { UsageBar } from '@/features/_shared/UsageBar'
import { cn } from '@/lib/utils'
import type { Status, Table } from './api'
import { DataTable } from './DataTable'
import { sortRows, type Column, type Sort } from './table'
import { formatMetric, formatTime, formatUnit, healthMeta, stateMeta, TONE_DOT, TONE_TEXT, whyMissing, type HealthTone, type Unit } from './format'

const TONE_ICON = { good: CircleCheck, warning: TriangleAlert, bad: CircleAlert, none: CircleHelp }

export function Tone({ tone, children, title }: { tone: HealthTone; children: ReactNode; title?: string }) {
  const Icon = TONE_ICON[tone]
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap', TONE_TEXT[tone])} title={title}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {children}
    </span>
  )
}

export function HealthLabel({ health }: { health: string }) {
  const meta = healthMeta(health)
  return <Tone tone={meta.tone}>{meta.label}</Tone>
}

export function StateLabel({ status }: { status: Status | undefined }) {
  const meta = stateMeta(status)
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap', TONE_TEXT[meta.tone])} title={status?.problem || undefined}>
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TONE_DOT[meta.tone])} />
      {meta.label}
    </span>
  )
}

export function NotAvailable({ why }: { why?: string }) {
  return (
    <span className={cn('text-muted-foreground', why && 'cursor-help underline decoration-dotted underline-offset-4')} title={why || undefined}>
      N/A
    </span>
  )
}

export function MetricValue({ status, metric }: { status: Status | undefined; metric: string }) {
  const v = status?.metrics?.[metric]
  if (v === undefined) return <NotAvailable why={whyMissing(status, metric)} />
  return <span className="whitespace-nowrap tabular-nums">{formatMetric(metric, v)}</span>
}

export function PercentCell({ status, metric }: { status: Status | undefined; metric: string }) {
  const v = status?.metrics?.[metric]
  if (v === undefined) return <NotAvailable why={whyMissing(status, metric)} />
  return <Percent value={v} />
}

export function Percent({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-1.5 @min-[70rem]:min-w-16">
      <div className="hidden min-w-6 flex-1 @min-[70rem]:block">
        <UsageBar percent={value} className="h-1.5" />
      </div>
      <span className="tabular-nums @min-[70rem]:w-8 @min-[70rem]:text-right">{Math.round(value)}%</span>
    </div>
  )
}

export function Tile({ label, value, note, tone }: { label: string; value: ReactNode; note?: string; tone?: HealthTone }) {
  return (
    <section aria-label={label} className="min-w-0 rounded-md border border-border bg-card/40 px-3 py-2.5" title={note}>
      <h3 className="truncate text-[11px] font-medium text-muted-foreground">{label}</h3>
      <p className={cn('mt-1 truncate text-lg leading-tight font-semibold tabular-nums', tone && TONE_TEXT[tone])}>{value}</p>
    </section>
  )
}

export function Panel({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn('min-w-0 overflow-hidden rounded-md border border-border bg-card/40', className)}>
      <div className="flex min-h-9 items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-center text-xs text-muted-foreground">{children}</p>
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

// What the page scrolls in, with the one padding every view shares.
export function Page({ children }: { children: ReactNode }) {
  return <div className="@container min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4">{children}</div>
}

export function PagedTable<T>({
  label,
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
  pageSize = 25,
}: {
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  empty: ReactNode
  pageSize?: number
}) {
  const [page, setPage] = useState(0)
  const [sort, setSort] = useState<Sort>(null)
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const current = Math.min(page, pages - 1)
  return (
    <>
      <DataTable
        label={label}
        columns={columns}
        rows={sortRows(rows, columns, sort).slice(current * pageSize, (current + 1) * pageSize)}
        rowKey={rowKey}
        onRowClick={onRowClick}
        empty={empty}
        sort={sort}
        onSort={setSort}
      />
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground tabular-nums">
          {current * pageSize + 1}–{Math.min(rows.length, (current + 1) * pageSize)} of {rows.length}
          <Button size="icon-xs" variant="ghost" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)}>
            <ChevronLeft />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="Next page" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
            <ChevronRight />
          </Button>
        </div>
      )}
    </>
  )
}

const KIND_UNIT: Record<string, Unit> = { number: 'number', bytes: 'bytes', ms: 'ms', seconds: 'seconds', percent: 'percent' }

function Cell({ value, kind }: { value: unknown; kind: string }) {
  if (value === null || value === undefined || value === '') return <span className="text-muted-foreground">–</span>
  const unit = KIND_UNIT[kind]
  if (unit && typeof value === 'number') return <span className="whitespace-nowrap tabular-nums">{formatUnit(value, unit)}</span>
  if (kind === 'time') return <span className="whitespace-nowrap tabular-nums">{formatTime(String(value))}</span>
  if (kind === 'code') {
    return (
      <code className="line-clamp-2 max-w-xl min-w-60 font-mono text-xs break-words" title={String(value)}>
        {String(value)}
      </code>
    )
  }
  return <span className="break-words">{String(value)}</span>
}

type DataRow = { key: string; cells: readonly unknown[] }

// A table as a database gives it.
export function DataPanel({ table, pageSize = 10 }: { table: Table; pageSize?: number }) {
  const columns: Column<DataRow>[] = table.columns.map((c, i) => ({
    id: String(i),
    header: c.label,
    cell: (r) => <Cell value={r.cells[i]} kind={c.kind} />,
    sort: (r) => {
      const v: unknown = r.cells[i]
      return typeof v === 'number' ? v : c.kind in KIND_UNIT ? -Infinity : String(v ?? '')
    },
  }))
  const rows = table.rows.map((cells, i): DataRow => ({ key: String(i), cells: cells ?? [] }))
  return (
    <Panel title={table.title}>
      {table.note ? (
        <Empty>N/A. {table.note}</Empty>
      ) : (
        <PagedTable label={table.title} columns={columns} rows={rows} rowKey={(r) => r.key} empty="Nothing to show" pageSize={pageSize} />
      )}
    </Panel>
  )
}
