import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useServerFiles, type Transfer } from '@/store/serverFiles'
import { useServersStore } from '@/store/servers'
import { isReachable } from '../health'
import { placeKind } from './fileInfo'

export const STATE: Record<string, string> = { waiting: 'Waiting', paused: 'Paused', succeeded: 'Done', failed: 'Failed', cancelled: 'Cancelled' }

export async function retry(t: Transfer) {
  try {
    // What broke the transfer is usually the connection.
    for (const id of new Set([t.request.fromId, t.request.toId])) {
      const servers = useServersStore.getState()
      if (placeKind(id) !== 'server' || isReachable(servers.status[id])) continue
      if (!isReachable(await servers.connect(id))) {
        throw new Error(`${servers.servers.find((s) => s.id === id)?.name ?? 'The server'} is not connected`)
      }
    }
    await api.retryServerTransfer(t.id)
  } catch (e) {
    toast.error('The transfer was not started again', { description: e instanceof Error ? e.message : String(e) })
  }
}

export async function remove(t: Transfer) {
  await api.removeServerTransfer(t.id).catch(() => {})
  useServerFiles.getState().dropTransfer(t.id)
}
