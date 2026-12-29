import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
  card,
}: {
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  selectedKey?: string | null
  onRowClick?: (row: T) => void
  empty: ReactNode
  // Inside a card: roomy rows under a darker header.
  card?: boolean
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
        <thead className={cn('sticky top-0 z-10', card ? 'bg-[color-mix(in_oklch,var(--sidebar),var(--background))]' : 'bg-background')}>
          <tr className="border-b border-border">
            {columns.map((c) => {
              const active = sort?.id === c.id
              return (
                <th
                  key={c.id}
                  aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                  className={cn('px-3 py-2 text-left align-middle text-xs font-medium tracking-wide whitespace-nowrap text-muted-foreground select-none hover:text-foreground', card && 'h-9 px-5 py-0 text-[13px] tracking-normal hover:text-muted-foreground', c.className)}
                >
                  {c.sort ? (
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                  'border-b border-border transition-colors last:border-b-0 hover:bg-muted/50',
                  onRowClick &&
                    'cursor-pointer outline-none select-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                  selected && 'bg-accent text-accent-foreground outline-1 -outline-offset-1 outline-primary/40',
                )}
              >
                {columns.map((c) => (
                  <td key={c.id} className={cn('px-3 py-1.5 align-middle', card && 'h-[55px] px-5 py-0', c.className)}>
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
    <div role="group" aria-label={label} className="-ml-2 flex flex-wrap gap-1">
      {options.map((o) => (
        <Button
          key={o.id}
          size="xs"
          variant="ghost"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={
            value === o.id
              ? 'bg-primary/15 text-primary ring-1 ring-primary/40 hover:bg-primary/20 hover:text-primary'
              : o.className
          }
        >
          {o.label} <span className="tabular-nums">{o.count}</span>
        </Button>
      ))}
    </div>
  )
}
