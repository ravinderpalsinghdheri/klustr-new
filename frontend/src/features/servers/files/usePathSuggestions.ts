import { useEffect, useState } from 'react'
import { useServerFiles } from '@/store/serverFiles'
import { useServersStore } from '@/store/servers'
import { isReachable } from '../health'
import { placeKind } from './fileInfo'
import { foldersIn, forgetFolders, isKnown } from '@/store/folderCache'
import { matching, resolveTyped, splitTyped, type Suggestion } from './typedPath'

const WAIT = 150
export const SHOWN = 200

type Found = { items: Suggestion[]; more: number; problem: string }
const NOTHING: Found = { items: [], more: 0, problem: '' }

export function useConnected(serverId: string): boolean {
  const linked = useServerFiles((s) => s.links[serverId]?.state === 'connected')
  const online = useServersStore((s) => isReachable(s.status[serverId]))
  const kind = placeKind(serverId)
  return kind === 'local' || (kind === 'server' ? online : linked)
}

async function find(serverId: string, text: string, base: string, home: string): Promise<Found> {
  const { head, tail } = splitTyped(text)
  const { names, more } = await foldersIn(serverId, resolveTyped(head || '.', base, home))
  let items = matching(names, head, tail, base, home)
  let problem = more ? 'Too many folders to list all of them' : ''
  // A whole name shows what is in that folder, before others that start alike.
  if (tail && names.includes(tail)) {
    const inside = `${head}${tail}/`
    try {
      const found = await foldersIn(serverId, resolveTyped(inside, base, home))
      items = [...matching(found.names, inside, '', base, home), ...items.filter((i) => i.name !== tail)]
    } catch (e) {
      problem = String(e)
    }
  }
  return { items: items.slice(0, SHOWN), more: Math.max(0, items.length - SHOWN), problem }
}

// The folders that go on from a typed path. loading is set until the answer
// is the one for this text.
export function usePathSuggestions(serverId: string, text: string, base: string, home: string, wanted: boolean): Found & { loading: boolean } {
  const connected = useConnected(serverId)
  const key = JSON.stringify([serverId, text, base, home])
  const [found, setFound] = useState<{ key: string; dir: string; result: Found }>({ key: '', dir: '', result: NOTHING })
  const dir = resolveTyped(splitTyped(text).head || '.', base, home)
  useEffect(() => {
    if (!connected) forgetFolders(serverId)
  }, [connected, serverId])
  useEffect(() => {
    if (!wanted || !connected) return
    let left = false
    const timer = setTimeout(() => {
      find(serverId, text, base, home)
        .catch((e): Found => ({ ...NOTHING, problem: String(e) }))
        .then((result) => !left && setFound({ key, dir, result }))
    }, isKnown(serverId, dir) ? 0 : WAIT)
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [wanted, connected, serverId, text, base, home, key, dir])
  if (!connected) return { ...NOTHING, problem: 'Not connected. Reconnect to the server to see its folders.', loading: false }
  if (found.key === key) return { ...found.result, loading: false }
  // While a name grows, what it narrows down stays in view.
  return found.dir === dir && found.key.startsWith(JSON.stringify([serverId]).slice(0, -1)) ? { ...found.result, loading: true } : { ...NOTHING, loading: true }
}
