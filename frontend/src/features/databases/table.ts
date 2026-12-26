import type { ReactNode } from 'react'

export type Column<T> = {
  id: string
  header: string
  cell: (row: T) => ReactNode
  // A column without a sort value is not sortable.
  sort?: (row: T) => string | number
  className?: string
}
export type Sort = { id: string; desc: boolean } | null

export function sortRows<T>(rows: T[], columns: Column<T>[], sort: Sort): T[] {
  const by = columns.find((c) => c.id === sort?.id)?.sort
  if (!by) return rows
  const sign = sort?.desc ? -1 : 1
  return [...rows].sort((a, b) => {
    const [x, y] = [by(a), by(b)]
    return sign * (typeof x === 'number' && typeof y === 'number' ? (x === y ? 0 : x - y) : String(x).localeCompare(String(y), undefined, { numeric: true }))
  })
}
