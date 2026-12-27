import { formatTimestamp } from '@/lib/time'
import type { ColumnId, Layout } from '@/store/fileColumns'
import type { FileEntry, SortKey } from '@/store/serverFiles'
import { formatBytes } from '../health'
import { fileLook, isFolder, ownerText, ownerTitle } from './fileInfo'

type FileColumn = {
  label: string
  // In pixels; the name takes what is left.
  width: number
  // Aligned to the right where the columns are fixed.
  end?: boolean
  className?: string
  text: (e: FileEntry) => string
  title?: (e: FileEntry) => string | undefined
}

export const FILE_COLUMNS: Record<Exclude<ColumnId, 'name'>, FileColumn> = {
  owner: { label: 'Owner/Group', width: 136, text: ownerText, title: ownerTitle },
  modified: { label: 'Date Modified', width: 160, text: (e) => (e.modified ? formatTimestamp(e.modified) : '–') },
  size: { label: 'Size', width: 68, end: true, className: 'tabular-nums', text: (e) => (isFolder(e) ? '–' : formatBytes(e.size)) },
  type: { label: 'Type', width: 104, text: (e) => fileLook(e).type, title: (e) => fileLook(e).type },
  permissions: {
    label: 'Permissions',
    width: 88,
    className: 'font-mono text-[11px]',
    text: (e) => e.mode || '–',
    title: (e) => (e.mode ? e.perm.toString(8).padStart(4, '0') : 'FTP does not say'),
  },
}

export const columnLabel = (id: ColumnId) => (id === 'name' ? 'Name' : FILE_COLUMNS[id].label)

// The Files page has these, and they cannot be changed there.
export const FIXED_COLUMNS: ColumnId[] = ['name', 'modified', 'size', 'type', 'permissions']
export const FIXED_WIDTHS: Layout['widths'] = { modified: 144, type: 88, permissions: 84 }
export const FIXED_SORTS: SortKey[] = ['name', 'modified', 'size']

const GAP = 12
const PADDING = 16

// A name that was resized leaves the rest of the panel empty.
export function columnGrid(columns: ColumnId[], widths: Layout['widths']) {
  const wide = columns.map((id) => widths[id] ?? (id === 'name' ? 128 : FILE_COLUMNS[id].width))
  const tracks = columns.map((id, i) => (id === 'name' && !widths.name ? `minmax(${wide[i]}px, 1fr)` : `${wide[i]}px`))
  return {
    gridTemplateColumns: tracks.join(' '),
    minWidth: wide.reduce((sum, w) => sum + w, 0) + GAP * (columns.length - 1) + 2 * PADDING,
  }
}
