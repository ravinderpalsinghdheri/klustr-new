import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Sort, SortKey } from './serverFiles'

// The columns of the FTP / SFTP window. This computer and the remote server
// have their own, and the remote ones hold for every server.

export type ColumnId = SortKey
export type Preset = 'default' | 'compact' | 'custom'
export type ColumnSide = 'local' | 'remote'

export const ALL_COLUMNS: ColumnId[] = ['name', 'owner', 'modified', 'size', 'type', 'permissions']
const PRESETS: Record<Exclude<Preset, 'custom'>, ColumnId[]> = {
  default: ALL_COLUMNS,
  compact: ['name', 'owner', 'size', 'type'],
}

export type Layout = {
  preset: Preset
  // The user's own choice, kept while a preset is on.
  custom: ColumnId[] | null
  order: ColumnId[]
  // In pixels, only for columns that were resized.
  widths: Partial<Record<ColumnId, number>>
  sort: Sort
  // Whether all this is still there after a restart.
  remember: boolean
}

export const MIN_WIDTH = 56
// Eight rem: a name stays readable.
export const MIN_NAME_WIDTH = 128
const MAX_WIDTH = 1200
export const clampWidth = (id: ColumnId, width: number) =>
  Math.round(Math.min(MAX_WIDTH, Math.max(id === 'name' ? MIN_NAME_WIDTH : MIN_WIDTH, width)))

export const DEFAULT_LAYOUT = Object.freeze<Layout>({
  preset: 'default', custom: null, order: ALL_COLUMNS, widths: {}, sort: { key: 'name', desc: false }, remember: true,
})

export function shownColumns({ preset, custom, order }: Layout): ColumnId[] {
  const shown = preset === 'custom' ? (custom ?? ALL_COLUMNS) : PRESETS[preset]
  return order.filter((id) => id === 'name' || shown.includes(id))
}

const isColumn = (id: unknown): id is ColumnId => ALL_COLUMNS.includes(id as ColumnId)

// What was saved may come from another version of the app.
export function restoreLayout(saved: unknown): Layout {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isColumn))] : [])
  const order = list(s.order)
  const widths = Object.entries((s.widths ?? {}) as object).filter(([id, w]) => isColumn(id) && Number.isFinite(w))
  const sort = s.sort as Partial<Sort> | undefined
  return {
    preset: s.preset === 'compact' || s.preset === 'custom' ? s.preset : 'default',
    custom: Array.isArray(s.custom) ? list(s.custom) : null,
    order: [...order, ...ALL_COLUMNS.filter((id) => !order.includes(id))],
    widths: Object.fromEntries(widths.map(([id, w]) => [id, clampWidth(id as ColumnId, w as number)])),
    sort: isColumn(sort?.key) ? { key: sort.key, desc: sort.desc === true } : DEFAULT_LAYOUT.sort,
    remember: s.remember !== false,
  }
}

type State = {
  local: Layout
  remote: Layout
  setPreset: (side: ColumnSide, preset: Preset) => void
  toggle: (side: ColumnSide, id: ColumnId) => void
  // Puts a shown column at a place among the shown ones.
  move: (side: ColumnSide, id: ColumnId, to: number) => void
  setWidths: (side: ColumnSide, widths: Layout['widths']) => void
  setSort: (side: ColumnSide, sort: Sort) => void
  setRemember: (side: ColumnSide, remember: boolean) => void
  reset: (side: ColumnSide) => void
}

const saved = (layout: Layout): Layout => (layout.remember ? layout : { ...DEFAULT_LAYOUT, remember: false })

export const useFileColumns = create<State>()(
  persist(
    (set) => {
      const change = (side: ColumnSide, next: (l: Layout) => Partial<Layout>) =>
        set((s) => ({ [side]: { ...s[side], ...next(s[side]) } }))
      return {
        local: DEFAULT_LAYOUT,
        remote: DEFAULT_LAYOUT,
        // Custom starts from what is on screen.
        setPreset: (side, preset) => change(side, (l) => ({ preset, ...(preset === 'custom' && !l.custom && { custom: shownColumns(l) }) })),
        toggle: (side, id) =>
          change(side, (l) => {
            if (id === 'name') return {}
            const shown = shownColumns(l)
            return { preset: 'custom', custom: shown.includes(id) ? shown.filter((c) => c !== id) : [...shown, id] }
          }),
        move: (side, id, to) =>
          change(side, (l) => {
            const rest = shownColumns(l).filter((c) => c !== id)
            const order = l.order.filter((c) => c !== id)
            const at = to < rest.length ? order.indexOf(rest[to]) : order.length
            return { order: [...order.slice(0, at), id, ...order.slice(at)] }
          }),
        setWidths: (side, widths) => change(side, () => ({ widths })),
        setSort: (side, sort) => change(side, () => ({ sort })),
        setRemember: (side, remember) => change(side, () => ({ remember })),
        reset: (side) => change(side, (l) => ({ ...DEFAULT_LAYOUT, remember: l.remember })),
      }
    },
    {
      name: 'klustr.files.columns',
      partialize: (s) => ({ local: saved(s.local), remote: saved(s.remote) }),
      merge: (from, now) => {
        const s = (from ?? {}) as Partial<State>
        return { ...now, local: restoreLayout(s.local), remote: restoreLayout(s.remote) }
      },
    },
  ),
)
