import { duration } from '@/features/servers/files/linkFailure'
import { plural } from '@/features/servers/files/fileInfo'
import { renamed } from '@/features/servers/files/transferText'
import type { Transfer } from '@/store/serverFiles'

export type QueueFilter = 'pending' | 'running' | 'completed' | 'failed'

const FILTER: Record<string, QueueFilter> = {
  waiting: 'pending', paused: 'pending', running: 'running', succeeded: 'completed', failed: 'failed', cancelled: 'failed',
}
export const filterOf = (t: Transfer): QueueFilter => FILTER[t.state] ?? 'pending'

const VERBS: Record<string, string> = { delete: 'Delete ', compress: 'Compress ', extract: 'Extract ' }

export function whatOf({ kind, request: { names, as } }: Transfer): string {
  return (VERBS[kind] ?? '') + (names.length > 1 ? plural(names.length) : renamed(names[0], as))
}

const end = (id: string) => (id === '' ? 'Local' : 'Server')
export const direction = ({ kind, request: { fromId, toId } }: Transfer) => ({ from: end(fromId), to: kind === 'copy' ? end(toId) : '' })

export function took(t: Transfer): string {
  const ms = Date.parse(t.endedAt) - Date.parse(t.startedAt)
  return Number.isFinite(ms) && ms >= 0 ? duration(Math.round(ms / 1000)) : '–'
}

// What is known about a finished copy. It is only called checked when the
// checksums of both sides were read and are the same.
export function checkOf(t: Transfer): { text: string; whole: boolean; why: string } | null {
  const { checkedItems: checked = 0, sizeOnlyItems: size = 0 } = t
  if (t.kind !== 'copy' || isOpen(t) || checked + size === 0) return null
  if (size === 0) return { text: `${plural(checked, 'file')} checked with SHA-256`, whole: true, why: 'The checksum of every copy is the same as that of the original.' }
  const why = 'The server gave no checksum, so only the size of the copy was compared.'
  if (checked === 0) return { text: 'Only size checked', whole: false, why }
  return { text: `${plural(checked, 'file')} checked with SHA-256, ${size} only by size`, whole: false, why }
}

const isOpen = (t: Transfer) => t.state === 'waiting' || t.state === 'running' || t.state === 'paused'
