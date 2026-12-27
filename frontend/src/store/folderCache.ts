import { api } from '@/lib/api'
import type { FileEntry } from './serverFiles'

export type Folders = { names: string[]; more: boolean }
type Kept = { at: number; folders?: Folders; asked?: Promise<Folders> }

const FRESH = 15_000
const LIMIT = 200
const kept = new Map<string, Kept>()
const keyOf = (serverId: string, dir: string) => `${serverId}\n${dir}`

function keep(key: string, value: Kept) {
  kept.delete(key)
  kept.set(key, value)
  if (kept.size > LIMIT) kept.delete(kept.keys().next().value!)
}

// The folder names in dir. Two who ask at once share one listing.
export function foldersIn(serverId: string, dir: string): Promise<Folders> {
  const key = keyOf(serverId, dir)
  const known = kept.get(key)
  if (known?.asked) return known.asked
  if (known?.folders && Date.now() - known.at < FRESH) return Promise.resolve(known.folders)
  const asked = api.listServerFolders(serverId, dir).then(
    ({ names, more }) => {
      const folders = { names: names ?? [], more }
      if (kept.get(key)?.asked === asked) keep(key, { at: Date.now(), folders })
      return folders
    },
    (e) => {
      if (kept.get(key)?.asked === asked) kept.delete(key)
      throw e
    },
  )
  keep(key, { at: Date.now(), asked })
  return asked
}

export const isKnown = (serverId: string, dir: string) => {
  const known = kept.get(keyOf(serverId, dir))
  return known?.folders !== undefined && Date.now() - known.at < FRESH
}

// A panel that lists a folder has the newest answer anyway.
export function rememberFolders(serverId: string, dir: string, entries: FileEntry[]) {
  const names = entries.filter((e) => e.type === 'dir' || e.toDir).map((e) => e.name).sort()
  keep(keyOf(serverId, dir), { at: Date.now(), folders: { names, more: false } })
}

export function forgetFolders(serverId?: string) {
  for (const key of [...kept.keys()]) if (serverId === undefined || key.startsWith(`${serverId}\n`)) kept.delete(key)
}
