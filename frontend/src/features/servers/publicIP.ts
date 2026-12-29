import { create } from 'zustand'
import { api } from '@/lib/api'
import type { ServersPublicIP } from '@/lib/api.generated'

// The public IP is this computer's, the same for every server, so it is
// asked once and shared. Nemesis keeps it a while and asks again only when
// it is old or the user refreshes.
type PublicIPState = {
  value: ServersPublicIP | null
  loading: boolean
  load: (force?: boolean) => Promise<void>
}

let pending: Promise<void> | null = null

export const usePublicIP = create<PublicIPState>((set, get) => ({
  value: null,
  loading: false,
  load: (force = false) => {
    if (pending) return pending
    if (!force && get().value) return Promise.resolve()
    set({ loading: true })
    pending = api
      .publicIP(force)
      .then((value) => set({ value }))
      .catch((e) => set({ value: { ip: '', family: '', source: '', checkedAt: '', error: String(e) } }))
      .finally(() => {
        pending = null
        set({ loading: false })
      })
    return pending
  },
}))

export const PUBLIC_IP_NOTE =
  'The address internet services see this computer’s traffic come from. Behind a VPN, proxy or corporate gateway this is their address, not necessarily your ISP’s.'
