import { useEffect, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api, type ServersCertificateInfo } from '@/lib/api'
import type { AuditFilter } from '@/lib/api.generated'
import { formatTimestamp } from '@/lib/time'
import { useServersStore } from '@/store/servers'
import { FormDialog } from '../files/FormDialog'
import { TYPE_LABEL } from '../logs/format'
import { LabeledField } from '../parts'
import { certStatus, copyPublicKey, credentialKind, credentialName, type Credential } from './credentials'

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid min-w-0 grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">{children}</dl>
}

export function Fact({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? 'allow-select max-h-32 overflow-y-auto font-mono text-[11px] break-all' : 'allow-select break-words'}>{children}</dd>
    </>
  )
}

export function CertificateFacts({ certificate: c }: { certificate: ServersCertificateInfo }) {
  const status = certStatus(c.status)
  return (
    <>
      <Fact label="Certificate"><span className={status.tone}>{status.text}</span>{c.problem && `: ${c.problem}`}</Fact>
      {c.status !== 'unreadable' && (
        <>
          <Fact label="Key ID">{c.keyId || '–'} (serial {c.serial})</Fact>
          <Fact label="Principals">{c.principals.join(', ') || 'None listed'}</Fact>
          <Fact label="Valid from">{c.validFrom ? formatTimestamp(c.validFrom) : 'Always'}</Fact>
          <Fact label="Expires">{c.validTo ? formatTimestamp(c.validTo) : 'Never'}</Fact>
          <Fact label="Signed by" mono>{c.caType} {c.caFingerprint}</Fact>
        </>
      )}
    </>
  )
}

export function DetailsDialog({ credential: k, onClose }: { credential: Credential; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">{credentialName(k)}</DialogTitle>
          <DialogDescription>Only the public half is shown. The private key stays in its file.</DialogDescription>
        </DialogHeader>
        <Facts>
          {k.certPath && <Fact label="Certificate file" mono>{k.certPath}</Fact>}
          <Fact label="Private key file" mono>{k.path || 'Held by the SSH agent'}</Fact>
          <Fact label="Type" mono>{credentialKind(k)}{k.bits > 0 && `, ${k.bits} bits`}</Fact>
          <Fact label="Fingerprint" mono>{k.fingerprint}</Fact>
          <Fact label="Passphrase">{k.added ? (k.encrypted ? 'Yes' : 'No') : 'Not checked'}</Fact>
          <Fact label="SSH agent">{k.inAgent ? 'Holds this key' : 'Does not hold it'}</Fact>
          {k.certificate && <CertificateFacts certificate={k.certificate} />}
          <Fact label="Used by">{servers.filter((s) => k.serverIds.includes(s.id)).map((s) => s.name).join(', ') || 'No server'}</Fact>
          <Fact label="Public key" mono>{k.publicKey}</Fact>
        </Facts>
        <DialogFooter>
          <Button variant="outline" onClick={() => void copyPublicKey(k)}>
            <Copy />
            Copy Public Key
          </Button>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RenameDialog({ credential, onRenamed, onClose }: { credential: Credential; onRenamed: () => void; onClose: () => void }) {
  const [name, setName] = useState(credentialName(credential))
  return (
    <FormDialog
      title="Rename credential"
      description="The name shown in Nemesis. The key file keeps its name."
      action="Rename"
      disabled={!name.trim()}
      onSubmit={() => api.renameLocalSSHKey(credential.id, name).then(onRenamed)}
      onClose={onClose}
    >
      <LabeledField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </LabeledField>
    </FormDialog>
  )
}

const openSessions = (serverIds: string[]): AuditFilter => ({
  from: '', to: '', serverId: '', serverIds, environment: '', status: 'connected', type: '', remoteUser: '', user: '', sourceIp: '',
  search: '', bookmarked: false, hasComments: false, refType: '', refId: '', oldest: false, page: 1, pageSize: 100,
})

export function RemoveDialog({ credential: k, onRemoved, onClose }: { credential: Credential; onRemoved: () => void; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers).filter((s) => k.serverIds.includes(s.id))
  // null until they are known; undefined when the history is not available.
  const [open, setOpen] = useState<Record<string, string[]> | null | undefined>(null)
  useEffect(() => {
    if (k.serverIds.length === 0) return
    let left = false
    api
      .listAccessSessions(openSessions(k.serverIds))
      .then((page) => {
        if (left) return
        const found: Record<string, string[]> = {}
        for (const row of page.rows) (found[row.serverId] ??= []).push(TYPE_LABEL[row.type] ?? row.type)
        setOpen(found)
      })
      .catch(() => !left && setOpen(undefined))
    return () => {
      left = true
    }
  }, [k])
  const failed = open === undefined
  const used = servers.length > 0
  return (
    <FormDialog
      title={`Remove ${credentialName(k)}?`}
      description={`It is taken out of Nemesis. The ${k.certPath ? 'certificate and key files stay' : 'key file stays'} on this computer.`}
      action={used ? 'Remove and unassign' : 'Remove'}
      destructive
      onSubmit={() => api.removeLocalSSHKey(k.id, servers.map((s) => s.id)).then(onRemoved)}
      onClose={onClose}
    >
      {used && (
        <div className="grid gap-2 text-xs">
          <p>
            {servers.length === 1 ? 'This server signs' : `These ${servers.length} servers sign`} in with it and{' '}
            {servers.length === 1 ? 'stays' : 'stay'} in the list, but without a sign-in. No other key is chosen for you: edit the server to do that.
            What is open now stays open, but once a connection ends, monitoring, shells, transfers and database tunnels cannot connect again until then.
          </p>
          <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {servers.map((s) => (
              <li key={s.id} className="grid gap-0.5 px-3 py-1.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate font-medium">{s.name}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{s.user}@{s.host}</span>
                </span>
                <span className="text-muted-foreground">
                  {open === null ? '…' : failed ? 'Sessions not known' : (open[s.id]?.join(', ') ?? 'No open session')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {k.inAgent && (
        <p className="text-xs text-muted-foreground">
          The SSH agent still holds this key, so servers that sign in with SSH Agent can go on using it.
        </p>
      )}
    </FormDialog>
  )
}
