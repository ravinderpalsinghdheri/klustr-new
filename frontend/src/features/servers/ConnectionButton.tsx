import { useState } from 'react'
import { Plug, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { selectSessionsOn, useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { connect } from './connect'
import { isReachable } from './health'
import { ConfirmDialog } from './parts'

async function disconnect(server: Server) {
  try {
    if (await useServersStore.getState().disconnect(server.id)) toast.success(`Disconnected from ${server.name}`)
  } catch (e) {
    toast.error(`${server.name} was not disconnected`, { description: String(e) })
  }
}

// The same button in the detail panel and in the file manager. What it shows comes
// from the store, so the two never disagree.
export function ConnectionButton({ server }: { server: Server }) {
  const status = useServersStore((s) => s.status[server.id])
  const switching = useServersStore((s) => s.switching[server.id])
  const sessions = useServersStore(selectSessionsOn(server.id))
  // While monitoring is off no first check comes by itself, so there is none to wait for.
  const monitored = useUIStore((s) => s.serverAutoRefresh)
  const [confirming, setConfirming] = useState(false)
  const connected = isReachable(status)
  const disconnects = switching ? switching === 'disconnect' : connected
  const Icon = disconnects ? Unplug : Plug
  const label = disconnects ? 'Disconnect' : 'Connect'
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        className={disconnects ? 'text-destructive hover:text-destructive' : undefined}
        aria-label={`${label} ${server.name}`}
        aria-busy={!!switching}
        title={disconnects ? 'Close the SSH connection. The server stays in the list.' : 'Sign in over SSH'}
        disabled={(!status && monitored) || !!switching}
        onClick={() => {
          if (!connected) void connect(server)
          else if (sessions > 0) setConfirming(true)
          else void disconnect(server)
        }}
      >
        {switching ? <Spinner /> : <Icon />}
        {switching ? (disconnects ? 'Disconnecting…' : 'Connecting…') : label}
      </Button>
      {confirming && (
        <ConfirmDialog
          title={`Disconnect ${server.name}?`}
          action="Disconnect"
          destructive
          onConfirm={() => void disconnect(server)}
          onClose={() => setConfirming(false)}
        >
          {sessions === 1 ? 'The open SSH session closes' : `All ${sessions} open SSH sessions close`}, and anything
          running in {sessions === 1 ? 'it' : 'them'} stops. The server stays in the list.
        </ConfirmDialog>
      )}
    </>
  )
}
