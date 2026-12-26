import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Column, Sort } from './table'

export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
  sort = null,
  onSort,
}: {
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  empty: ReactNode
  sort?: Sort
  onSort?: (sort: Sort) => void
}) {
  return (
    <div className="@container overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-border">
            {columns.map((c) => {
              const active = sort?.id === c.id
              const Icon = !active ? ChevronsUpDown : sort.desc ? ArrowDown : ArrowUp
              return (
                <th
                  key={c.id}
                  aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                  className={cn('px-2 py-2 text-left align-middle font-medium first:pl-3 last:pr-3 text-muted-foreground', c.className)}
                >
                  {c.sort && onSort ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onSort(!active ? { id: c.id, desc: false } : sort.desc ? null : { id: c.id, desc: true })}
                    >
                      {c.header}
                      <Icon className={cn('size-3', !active && 'opacity-30')} />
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
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-3 py-6 text-center text-xs text-muted-foreground">
                {empty}
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              tabIndex={onRowClick ? 0 : undefined}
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
                onRowClick && 'cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
              )}
            >
              {columns.map((c) => (
                <td key={c.id} className={cn('px-2 py-1.5 align-middle first:pl-3 last:pr-3', c.className)}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
