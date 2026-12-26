import { toast } from 'sonner'
import { useServersStore, type Server } from '@/store/servers'
import { isReachable, serverHealth } from './health'

// Signs in to a server now, whatever its last check said, and tells how it went.
export async function connect(server: Server) {
  const store = useServersStore.getState()
  const status = await store.connect(server.id)
  if (!status) return
  if (isReachable(status)) {
    toast.success(`Connected to ${server.name}`)
    return
  }
  toast.error(`Could not connect to ${server.name}`, { description: serverHealth(status).detail })
  // The panel is where a password is typed or a host key confirmed.
  if (status.needs || status.state.startsWith('hostkey')) store.select(server.id)
}
