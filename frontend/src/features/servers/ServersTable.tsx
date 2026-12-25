import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export type Column<T> = {
  id: string
  header: string
  cell: (row: T) => ReactNode
  // A column without a sort value is not sortable.
  sort?: (row: T) => string | number
  className?: string
}

export function ServersTable<T>({
  label,
  columns,
  rows,
  rowKey,
  selectedKey,
  onRowClick,
  empty,
}: {
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  selectedKey?: string | null
  onRowClick?: (row: T) => void
  empty: ReactNode
}) {
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null)
  const sorted = useMemo(() => {
    const by = columns.find((c) => c.id === sort?.id)?.sort
    if (!by) return rows
    const sign = sort?.desc ? -1 : 1
    return [...rows].sort((a, b) => {
      const x = by(a)
      const y = by(b)
      return sign * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }))
    })
  }, [columns, rows, sort])

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table aria-label={label} className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-background">
          <tr className="border-b border-border">
            {columns.map((c) => {
              const active = sort?.id === c.id
              return (
                <th
                  key={c.id}
                  aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                  className={cn('px-3 py-2 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground', c.className)}
                >
                  {c.sort ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setSort(!active ? { id: c.id, desc: false } : sort.desc ? null : { id: c.id, desc: true })}
                    >
                      {c.header}
                      {!active ? (
                        <ChevronsUpDown className="size-3 opacity-30" />
                      ) : sort.desc ? (
                        <ArrowDown className="size-3" />
                      ) : (
                        <ArrowUp className="size-3" />
                      )}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-sm text-muted-foreground">
                {empty}
              </td>
            </tr>
          )}
          {sorted.map((row) => {
            const key = rowKey(row)
            const selected = selectedKey === key
            return (
              <tr
                key={key}
                tabIndex={onRowClick ? 0 : undefined}
                aria-selected={onRowClick ? selected : undefined}
                onClick={onRowClick && (() => onRowClick(row))}
                onKeyDown={
                  onRowClick &&
                  ((e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      onRowClick(row)
                    }
                  })
                }
                className={cn(
                  'border-b border-border last:border-b-0',
                  onRowClick &&
                    'cursor-pointer outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                  selected && 'bg-accent text-accent-foreground hover:bg-accent',
                )}
              >
                {columns.map((c) => (
                  <td key={c.id} className={cn('px-3 py-1.5 align-middle', c.className)}>
                    {c.cell(row)}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function FilterChips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { id: T; label: string; count: number; className?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            value === o.id ? 'border-primary bg-primary/15' : 'border-border hover:bg-muted',
            o.className,
          )}
        >
          {o.label} <span className="tabular-nums">{o.count}</span>
        </button>
      ))}
    </div>
  )
}
