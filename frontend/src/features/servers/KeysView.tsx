import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ServersLocalKey } from '@/lib/api'
import { ClipboardSetText } from '@/lib/runtime'
import { useUIStore } from '@/store/ui'
import { useServersStore, type Server } from '@/store/servers'
import { inGroup, isReachable } from './health'
import { ConfirmDialog, ServerPicker, ViewHeader } from './parts'
import { ServerDialog } from './ServerDialog'
import { ServersTable, type Column } from './ServersTable'
import { AUTH_LABELS } from './signIn'

export function KeysView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const group = useServersStore((s) => s.group)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [keys, setKeys] = useState<ServersLocalKey[] | null>(null)
  const [installing, setInstalling] = useState<ServersLocalKey | null>(null)
  const [editing, setEditing] = useState<Server | null>(null)
  const [forgetting, setForgetting] = useState<Server | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .listLocalSSHKeys()
      .then((list) => !cancelled && setKeys(list))
      .catch(() => !cancelled && setKeys([]))
    return () => {
      cancelled = true
    }
  }, [])

  const forget = (server: Server) =>
    api
      .forgetServerHostKey(server.id)
      .then(() => useServersStore.getState().check(server.id, true))
      .catch((e) => toast.error('The host key was not removed', { description: String(e) }))

  const access: Column<Server>[] = [
    { id: 'name', header: 'Server', sort: (s) => s.name, cell: (s) => <span className="font-medium">{s.name}</span> },
    { id: 'user', header: 'User', sort: (s) => s.user, cell: (s) => <span className="font-mono text-xs">{s.user}</span> },
    {
      id: 'auth',
      header: 'Signs in with',
      sort: (s) => s.auth,
      cell: (s) => (
        <div>
          {AUTH_LABELS[s.auth]}
          {s.keyPath && <div className="font-mono text-[11px] text-muted-foreground">{s.keyPath}</div>}
        </div>
      ),
    },
    {
      id: 'hostkey',
      header: 'Host key',
      cell: (s) => (
        <span className="allow-select font-mono text-[11px] break-all text-muted-foreground">
          {(isReachable(status[s.id]) && status[s.id]?.hostKey.fingerprint) || '–'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: '',
      cell: (s) => (
        <div className="flex justify-end gap-1.5">
          <Button size="xs" variant="outline" onClick={() => setEditing(s)}>
            Edit
          </Button>
          <Button size="xs" variant="outline" onClick={() => setForgetting(s)}>
            Forget host key
          </Button>
        </div>
      ),
    },
  ]

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewHeader title="Keys and access" />
      <section aria-label="Keys on this computer" className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border">
        <h2 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">Keys on this computer</h2>
        {keys?.length === 0 && (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            No key pairs in ~/.ssh and none in the SSH agent. Create one with ssh-keygen.
          </p>
        )}
        {keys?.map((key) => (
          <div key={key.fingerprint} className="flex items-center gap-3 border-t border-border/60 px-4 py-2 text-xs first-of-type:border-t-0">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{key.path || key.comment || 'Key in the SSH agent'}</div>
              <div className="allow-select truncate font-mono text-[11px] text-muted-foreground">
                {key.type} · {key.fingerprint}
                {key.inAgent && ' · in the agent'}
              </div>
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                ClipboardSetText(key.publicKey)
                  .then(() => toast.success('Copied the public key'))
                  .catch((e) => toast.error('Could not copy', { description: String(e) }))
              }
            >
              Copy public key
            </Button>
            <Button size="xs" variant="outline" disabled={readOnly} onClick={() => setInstalling(key)}>
              Add to servers
            </Button>
          </div>
        ))}
      </section>
      <h2 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">Access to servers</h2>
      <ServersTable
        label="Access to servers"
        columns={access}
        rows={servers.filter((s) => inGroup(s, group))}
        rowKey={(s) => s.id}
        empty="No servers yet."
      />
      {editing && <ServerDialog server={editing} onClose={() => setEditing(null)} />}
      {installing && <InstallKeyDialog localKey={installing} onClose={() => setInstalling(null)} />}
      {forgetting && (
        <ConfirmDialog
          title={`Forget the host key of ${forgetting.name}?`}
          action="Forget"
          onConfirm={() => void forget(forgetting)}
          onClose={() => setForgetting(null)}
        >
          You confirm its key again on the next connection. Open SSH sessions to it close.
        </ConfirmDialog>
      )}
    </div>
  )
}

function InstallKeyDialog({ localKey, onClose }: { localKey: ServersLocalKey; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const targets = servers.filter((s) => isReachable(status[s.id]) && status[s.id]?.platform === 'linux')
  const [picked, setPicked] = useState<string[]>([])
  const install = useMutation({
    mutationFn: async () => {
      const chosen = targets.filter((s) => picked.includes(s.id))
      const results = await Promise.allSettled(chosen.map((s) => api.installServerKey(s.id, localKey.fingerprint)))
      const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${chosen[i].name}: ${String(r.reason)}`] : []))
      if (failed.length > 0) throw new Error(failed.join('\n'))
      return chosen.length
    },
    onSuccess: (count) => {
      toast.success(`Added the key to ${count} server${count === 1 ? '' : 's'}`)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !install.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add key to servers</DialogTitle>
          <DialogDescription>
            Adds the public key to ~/.ssh/authorized_keys of the user each server is signed in with. Whoever holds the
            private key can then sign in.
          </DialogDescription>
        </DialogHeader>
        <p className="font-mono text-[11px] break-all text-muted-foreground">{localKey.fingerprint}</p>
        {targets.length === 0 ? (
          <p className="text-xs text-muted-foreground">No Linux server is online.</p>
        ) : (
          <ServerPicker servers={targets} selected={picked} onChange={setPicked} />
        )}
        {install.error && <ErrorBox message={install.error.message} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={install.isPending}>
            Cancel
          </Button>
          <Button onClick={() => install.mutate()} disabled={install.isPending || picked.length === 0}>
            {install.isPending && <Spinner />}
            Add key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
