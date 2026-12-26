import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api, type ServersLocalKey } from '@/lib/api'
import { ClipboardSetText } from '@/lib/runtime'
import { useUIStore } from '@/store/ui'
import { selectGroup, useServersStore, type Server } from '@/store/servers'
import { AddKeyDialog } from './AddKeyDialog'
import { inGroup, isReachable, listCount } from './health'
import { InstallKeyDialog } from './InstallKeyDialog'
import { KeyDetailsDialog, KeyStatus, RenameKeyDialog } from './KeyDialogs'
import { ConfirmDialog, SectionHeading, ViewHeader } from './parts'
import { ServerDialog } from './ServerDialog'
import { ServersTable, type Column } from './ServersTable'
import { AUTH_LABELS } from './signIn'

export function KeysView() {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const group = useServersStore(selectGroup)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [keys, setKeys] = useState<ServersLocalKey[] | null>(null)
  const [installing, setInstalling] = useState<ServersLocalKey | null>(null)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<ServersLocalKey | null>(null)
  const [details, setDetails] = useState<ServersLocalKey | null>(null)
  const [renaming, setRenaming] = useState<ServersLocalKey | null>(null)
  const [reload, setReload] = useState(0)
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
  }, [reload])

  const remove = (key: ServersLocalKey) =>
    api
      .removeLocalSSHKey(key.fingerprint)
      .then(() => setReload((n) => n + 1))
      .catch((e) => toast.error('The key was not removed', { description: String(e) }))

  const forget = (server: Server) =>
    api
      .forgetServerHostKey(server.id)
      .then(() => useServersStore.getState().check(server.id, true))
      .catch((e) => toast.error('The host key was not removed', { description: String(e) }))

  const reached = servers.filter((s) => inGroup(s, group))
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
      <ViewHeader
        title="Keys and access"
        count={`${listCount(keys?.length ?? 0, keys?.length ?? 0, 'key')}, ${listCount(reached.length, reached.length, 'server', group?.name ?? null)}`}
      >
        <Button size="sm" onClick={() => setAdding(true)}>
          <Plus />
          Add SSH Key
        </Button>
      </ViewHeader>
      <section aria-label="Keys on this computer" className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border">
        <SectionHeading className="px-4 pt-3 pb-1">Keys on this computer</SectionHeading>
        {keys?.length === 0 && (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            No key pairs in ~/.ssh and none in the SSH agent. Create one with ssh-keygen.
          </p>
        )}
        {keys?.map((key) => (
          <div key={key.fingerprint} className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 border-t border-border px-4 py-1.5 text-xs transition-colors first-of-type:border-t-0 hover:bg-muted/50">
            <div className="min-w-64 flex-1">
              <div className="truncate text-sm font-medium">{key.name || key.path || key.comment || 'Key in the SSH agent'}</div>
              {key.name && (
                <div className="allow-select truncate font-mono text-[11px] text-muted-foreground" title={key.path}>
                  {key.path}
                </div>
              )}
              <div className="allow-select flex font-mono text-[11px] whitespace-pre text-muted-foreground">
                <span className="truncate">
                  {key.type} · {key.fingerprint}
                </span>
                {' · '}
                <KeyStatus localKey={key} />
              </div>
            </div>
            <Button size="xs" variant="outline" onClick={() => setDetails(key)}>
              Details
            </Button>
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
            {key.added && (
              <>
                <Button size="xs" variant="outline" onClick={() => setRenaming(key)}>
                  Rename
                </Button>
                <Button size="xs" variant="outline" onClick={() => setRemoving(key)}>
                  Remove key
                </Button>
              </>
            )}
          </div>
        ))}
      </section>
      <SectionHeading className="px-4 pt-3 pb-1">Access to servers</SectionHeading>
      <ServersTable
        label="Access to servers"
        columns={access}
        rows={reached}
        rowKey={(s) => s.id}
        empty="No servers yet."
      />
      {adding && <AddKeyDialog onAdded={() => setReload((n) => n + 1)} onClose={() => setAdding(false)} />}
      {details && <KeyDetailsDialog localKey={details} onClose={() => setDetails(null)} />}
      {renaming && (
        <RenameKeyDialog
          localKey={renaming}
          onRenamed={() => setReload((n) => n + 1)}
          onClose={() => setRenaming(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name} from the list?`}
          action="Remove"
          destructive
          onConfirm={() => void remove(removing)}
          onClose={() => setRemoving(null)}
        >
          The key file stays on this computer, and servers that use it keep working.
        </ConfirmDialog>
      )}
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
