import { useEffect, useMemo, useState } from 'react'
import { History, LayoutGrid, List, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api, type ServersHostKeyInfo } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useSSHKeys } from '@/store/sshKeys'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { listCount } from './health'
import { ActivityDialog } from './keys/ActivityDialog'
import { AddCredentialDialog } from './keys/AddCredentialDialog'
import { AssignDialog } from './keys/AssignDialog'
import { CredentialCards, type Layout } from './keys/CredentialCards'
import { DetailsDialog, RemoveDialog, RenameDialog } from './keys/CredentialDialogs'
import { CredentialPanel, type PanelAction, type ServerAction } from './keys/CredentialPanel'
import { filterCredentials, filterServers, type Credential } from './keys/credentials'
import { HostKeyDialog } from './keys/HostKeyDialog'
import { ConfirmDialog, FilterInput } from './parts'
import { ServerDialog } from './ServerDialog'

const LAYOUT = 'klustr.keys.layout'
const LAYOUTS = [
  { id: 'grid', label: 'Grid View', icon: LayoutGrid },
  { id: 'list', label: 'List View', icon: List },
] as const

type Open = { action: PanelAction; credential: Credential } | { action: 'add' | 'activity' }

export function KeysView() {
  const servers = useServersStore((s) => s.servers)
  // A connection made or refused is when a host key was seen.
  const states = useServersStore((s) => s.servers.map((x) => s.status[x.id]?.state ?? '').join())
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const { credentials: found, error, load } = useSSHKeys()
  // The ones the user added come before those that were only found.
  const credentials = useMemo(() => found && [...found].sort((a, b) => Number(b.added) - Number(a.added)), [found])
  const [hostKeys, setHostKeys] = useState<Record<string, ServersHostKeyInfo>>({})
  const [reload, setReload] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const [filter, setFilter] = useState('')
  const [layout, setLayout] = useState<Layout>(() => (localStorage.getItem(LAYOUT) === 'list' ? 'list' : 'grid'))
  const [open, setOpen] = useState<Open | null>(null)
  const [onServer, setOnServer] = useState<{ action: ServerAction; server: Server } | null>(null)
  const refresh = () => {
    setReload((n) => n + 1)
    void load()
  }

  // Editing or removing a server changes what a credential is used for.
  useEffect(() => void load(), [load, servers])
  useEffect(() => {
    if (error) toast.error('The credentials could not be read', { description: error })
  }, [error])
  useEffect(() => {
    let left = false
    api
      .listServerHostKeys()
      .then((list) => !left && setHostKeys(Object.fromEntries(list.map((h) => [h.serverId, h]))))
      .catch(console.error)
    return () => {
      left = true
    }
  }, [reload, servers, states])

  const shown = useMemo(() => filterCredentials(credentials ?? [], servers, filter), [credentials, servers, filter])
  const selected = shown.find((k) => k.id === selectedId) ?? shown[0] ?? null
  const rows = filterServers(servers, all ? null : selected, filter)
  const total = credentials?.length ?? 0

  const forget = (server: Server) =>
    api
      .forgetServerHostKey(server.id)
      .then(() => useServersStore.getState().check(server.id, true))
      .then(refresh)
      .catch((e) => toast.error('The host key was not removed', { description: String(e) }))

  const closeServer = () => setOnServer(null)
  const close = () => setOpen(null)
  return (
    <div className="@container flex min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
        <div className="mr-auto">
          <h1 className="text-base font-semibold">Keys and Access</h1>
          <p className="text-xs text-muted-foreground">
            {listCount(total, total, 'credential')}, {listCount(servers.length, servers.length, 'server')}
          </p>
        </div>
        <FilterInput value={filter} onChange={setFilter} placeholder="Search keys and servers" />
        <div role="group" aria-label="View" className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
          {LAYOUTS.map(({ id, label, icon: Icon }) => (
            <Button
              key={id}
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              title={label}
              aria-pressed={layout === id}
              className={cn(layout === id ? 'bg-primary! text-primary-foreground!' : 'text-muted-foreground')}
              onClick={() => {
                setLayout(id)
                localStorage.setItem(LAYOUT, id)
              }}
            >
              <Icon />
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen({ action: 'activity' })}>
          <History />
          Activity
        </Button>
        <Button size="sm" onClick={() => setOpen({ action: 'add' })}>
          <Plus />
          Add Credential
        </Button>
      </header>

      <div className="max-h-[45%] shrink-0 overflow-y-auto p-4">
        {shown.length > 0 ? (
          <CredentialCards
            credentials={shown}
            selectedId={selected?.id ?? null}
            layout={layout}
            onSelect={(id) => {
              setSelectedId(id)
              setAll(false)
            }}
          />
        ) : (
          credentials && (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {total > 0 ? 'No credential matches the search.' : 'No credentials yet. Add one with Add Credential.'}
            </p>
          )
        )}
      </div>

      <CredentialPanel
        credential={selected}
        credentials={credentials ?? []}
        servers={rows}
        hostKeys={hostKeys}
        all={all}
        onAll={setAll}
        readOnly={readOnly}
        onAction={(action) => selected && setOpen({ action, credential: selected })}
        onServer={(action, server) => setOnServer({ action, server })}
      />

      {open?.action === 'add' && (
        <AddCredentialDialog
          credentials={credentials ?? []}
          onAdded={(id) => {
            if (id) setSelectedId(id)
            setFilter('')
            refresh()
          }}
          onAssign={(credential) => setOpen({ action: 'assign', credential })}
          onClose={close}
        />
      )}
      {open?.action === 'activity' && <ActivityDialog onClose={close} />}
      {open?.action === 'details' && <DetailsDialog credential={open.credential} onClose={close} />}
      {open?.action === 'rename' && <RenameDialog credential={open.credential} onRenamed={refresh} onClose={close} />}
      {open?.action === 'remove' && <RemoveDialog credential={open.credential} onRemoved={() => {
            refresh()
            void useServersStore.getState().load()
          }} onClose={close} />}
      {open?.action === 'assign' && (
        <AssignDialog
          credential={open.credential}
          credentials={credentials ?? []}
          onClose={() => {
            close()
            refresh()
          }}
        />
      )}
      {onServer?.action === 'edit' && <ServerDialog server={onServer.server} onClose={closeServer} />}
      {onServer?.action === 'hostKey' && hostKeys[onServer.server.id] && (
        <HostKeyDialog
          server={onServer.server}
          info={hostKeys[onServer.server.id]}
          onChanged={refresh}
          onForget={() => setOnServer({ action: 'forget', server: onServer.server })}
          onClose={closeServer}
        />
      )}
      {onServer?.action === 'forget' && (
        <ConfirmDialog
          title={`Forget the host key of ${onServer.server.name}?`}
          action="Forget"
          onConfirm={() => void forget(onServer.server)}
          onClose={closeServer}
        >
          You confirm its key again on the next connection. Open SSH sessions to it close. Your own keys are not touched.
        </ConfirmDialog>
      )}
    </div>
  )
}
