import { useEffect, useState } from 'react'
import { api, type ServersAccount } from '@/lib/api'

const WAIT = 350

// Looks up what is typed on the computer with the files. null while it is not
// known yet, and for an empty text.
export function useAccount(serverId: string, text: string, group: boolean, numeric: boolean): ServersAccount | null {
  const key = JSON.stringify([serverId, text, group, numeric])
  const [found, setFound] = useState<{ key: string; account: ServersAccount } | null>(null)
  useEffect(() => {
    if (!text) return
    let left = false
    const timer = setTimeout(() => {
      api.resolveServerAccount(serverId, text, group, numeric)
        .catch((e) => ({ name: '', id: '', problem: String(e) }))
        .then((account) => !left && setFound({ key, account }))
    }, WAIT)
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [serverId, text, group, numeric, key])
  return text && found?.key === key ? found.account : null
}
