import { useState } from 'react'
import { Plug, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { selectSessionsOn, useServersStore, type Server } from '@/store/servers'
import { isReachable, serverHealth } from './health'
import { ConfirmDialog } from './parts'

async function connect(server: Server) {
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

async function disconnect(server: Server) {
  try {
    if (await useServersStore.getState().disconnect(server.id)) toast.success(`Disconnected from ${server.name}`)
  } catch (e) {
    toast.error(`${server.name} was not disconnected`, { description: String(e) })
  }
}

// The same button in the table and in the detail panel. What it shows comes
// from the store, so the two never disagree.
export function ConnectionButton({ server, inTable }: { server: Server; inTable?: boolean }) {
  const status = useServersStore((s) => s.status[server.id])
  const switching = useServersStore((s) => s.switching[server.id])
  const sessions = useServersStore(selectSessionsOn(server.id))
  const [confirming, setConfirming] = useState(false)
  const connected = isReachable(status)
  const disconnects = switching ? switching === 'disconnect' : connected
  const Icon = disconnects ? Unplug : Plug
  const label = disconnects ? 'Disconnect' : 'Connect'
  return (
    // The dialog is a child of the table row to React, so its clicks would select
    // the row. So would one on the disabled button, which lets it through.
    <span className={inTable ? 'inline-flex' : 'contents'} onClick={(e) => e.stopPropagation()}>
      <Button
        size={inTable ? 'xs' : 'sm'}
        variant="outline"
        className={cn(
          inTable && '@3xl:min-w-28',
          disconnects && 'border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive',
        )}
        aria-label={`${label} ${server.name}`}
        aria-busy={!!switching}
        title={disconnects ? 'Close the SSH connection. The server stays in the list.' : 'Sign in over SSH'}
        disabled={!status || !!switching}
        onClick={() => {
          if (!connected) void connect(server)
          else if (sessions > 0) setConfirming(true)
          else void disconnect(server)
        }}
      >
        {switching ? <Spinner /> : <Icon />}
        <span className={inTable ? '@max-3xl:hidden' : undefined}>
          {switching ? (disconnects ? 'Disconnecting…' : 'Connecting…') : label}
        </span>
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
    </span>
  )
}
