import { useEffect } from 'react'
import { create } from 'zustand'
import { api, type ServersLocalKey } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'

type Credentials = {
  // null until they are known.
  credentials: ServersLocalKey[] | null
  error: string
  load: () => Promise<void>
}

let asked = 0

// The one list of credentials of a window. Everything that shows or offers a key
// reads it from here, so a key that is removed is gone everywhere at once.
export const useSSHKeysStore = create<Credentials>((set) => ({
  credentials: null,
  error: '',
  load: async () => {
    const mine = ++asked
    try {
      const credentials = await api.listLocalSSHKeys()
      if (mine === asked) set({ credentials, error: '' })
    } catch (e) {
      if (mine === asked) set((s) => ({ credentials: s.credentials ?? [], error: String(e) }))
    }
  },
}))

// Keeps the list up to date while the caller is shown. Go tells every window
// when a credential was added, renamed, assigned or removed.
export function useSSHKeys(): Credentials {
  const state = useSSHKeysStore()
  const { load } = state
  useEffect(() => {
    void load()
    return EventsOn('credentials:changed', () => void load())
  }, [load])
  return state
}
