import type { ReactNode } from 'react'
import { Pencil, ServerCog, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ServersHostKeyInfo } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { Server } from '@/store/servers'
import { HEALTH_TEXT } from '../health'
import { needsSignIn } from '../signIn'
import { ServersTable, type Column } from '../ServersTable'
import { credentialKind, credentialName, HOST_KEY_STATUS, shownHostKey, signsInWith, type Credential } from './credentials'

export type PanelAction = 'details' | 'rename' | 'remove' | 'assign'
export type ServerAction = 'edit' | 'hostKey' | 'forget'

export function CredentialPanel({ credential, credentials, servers, hostKeys, all, onAll, readOnly, onAction, onServer }: {
  credential: Credential | null
  credentials: Credential[]
  servers: Server[]
  hostKeys: Record<string, ServersHostKeyInfo>
  all: boolean
  onAll: (all: boolean) => void
  readOnly: boolean
  onAction: (action: PanelAction) => void
  onServer: (action: ServerAction, server: Server) => void
}) {
  const columns: Column<Server>[] = [
    { id: 'name', header: 'Server', sort: (s) => s.name, cell: (s) => <span className="font-medium">{s.name}</span> },
    {
      id: 'user',
      header: 'User',
      sort: (s) => s.user,
      cell: (s) => (
        <div>
          <span className="font-mono text-xs">{s.user}</span>
          <div className="text-[11px]"><span className={needsSignIn(s) ? HEALTH_TEXT.warning : 'text-muted-foreground'}>{signsInWith(s, credentials)}</span></div>
        </div>
      ),
    },
    {
      id: 'hostkey',
      header: 'Host key',
      cell: (s) => {
        const info = hostKeys[s.id]
        const status = info && HOST_KEY_STATUS[info.status]
        return (
          <button
            type="button"
            title="View host key"
            onClick={() => onServer('hostKey', s)}
            className="block max-w-full rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="block font-mono text-[11px] break-all text-muted-foreground">{shownHostKey(info)?.fingerprint ?? '–'}</span>
            {status && <span className={cn('block text-[11px]', status.tone)}>{status.text}</span>}
          </button>
        )
      },
    },
    {
      id: 'actions',
      header: 'Actions',
      className: 'w-0 whitespace-nowrap',
      cell: (s) => (
        <div className="flex gap-1.5">
          <Button size="xs" variant="outline" onClick={() => onServer('edit', s)}>Edit</Button>
          <Button size="xs" variant="outline" disabled={!hostKeys[s.id]?.keys.length} onClick={() => onServer('forget', s)}>Forget Host Key</Button>
        </div>
      ),
    },
  ]
  const name = credential ? credentialName(credential) : ''
  const heading = all || !credential ? 'All servers' : `Servers using ${name}`
  return (
    <section aria-label={heading} className="flex min-h-48 flex-1 flex-col border-t border-border">
      <div className="flex shrink-0 flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="truncate text-sm font-semibold">{heading}</h2>
          {credential && <Meta credential={credential} />}
        </div>
        {credential && (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" aria-pressed={all} onClick={() => onAll(!all)} className={cn(all && 'border-primary! bg-primary/20!')}>Show All</Button>
            <Button size="sm" variant="outline" onClick={() => onAction('details')}>Details</Button>
            <Button size="sm" variant="outline" disabled={!credential.path} title={credential.path ? undefined : 'Only the SSH agent holds this key'} onClick={() => onAction('rename')}>
              <Pencil />
              Rename
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!credential.path}
              title={credential.path ? undefined : 'Only the SSH agent holds this key. Take it out with ssh-add -d.'}
              onClick={() => onAction('remove')}
            >
              <Trash2 />
              Remove Key
            </Button>
            <Button size="sm" disabled={readOnly} title={readOnly ? 'Read-only mode is on' : undefined} onClick={() => onAction('assign')}>
              <ServerCog />
              Add to Servers
            </Button>
          </div>
        )}
      </div>
      <ServersTable
        label={heading}
        columns={columns}
        rows={servers}
        rowKey={(s) => s.id}
        empty={all || !credential ? 'No servers.' : 'No server signs in with it.'}
      />
    </section>
  )
}

function Meta({ credential: k }: { credential: Credential }) {
  const part = (key: string, text: ReactNode, mono = false) => <span key={key} className={cn('break-all', mono && 'font-mono text-[11px]')}>{text}</span>
  return (
    <>
      <p className="allow-select mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        {part('path', k.certPath || k.path || 'Held by the SSH agent', true)}
        {part('kind', credentialKind(k), true)}
        {part('fingerprint', k.fingerprint, true)}
        {k.path && part('agent', k.inAgent ? 'In the SSH agent' : 'Not in the SSH agent')}
      </p>
      {k.exposed && (
        <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
          Other users of this computer can read this key file. To stop that: <span className="allow-select font-mono text-[11px]">chmod 600 {k.path}</span>
        </p>
      )}
      {k.certificate?.problem && <p className="mt-1 text-xs text-destructive">{k.certificate.problem}</p>}
    </>
  )
}
