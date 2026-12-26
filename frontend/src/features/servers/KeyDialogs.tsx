import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ServersLocalKey } from '@/lib/api'
import { useServersStore } from '@/store/servers'
import { HEALTH_TEXT } from './health'
import { LabeledField } from './parts'

export function KeyStatus({ localKey }: { localKey: ServersLocalKey }) {
  if (localKey.missing) return <span className={HEALTH_TEXT.offline}>File not found</span>
  if (localKey.inAgent) return <>in the agent</>
  if (localKey.encrypted) return <span className={HEALTH_TEXT.warning}>Needs passphrase</span>
  return <span className={HEALTH_TEXT.online}>Ready</span>
}

export function KeyDetailsDialog({ localKey, onClose }: { localKey: ServersLocalKey; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const users = localKey.path ? servers.filter((s) => s.auth === 'key' && s.keyPath === localKey.path) : []
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate">{localKey.name || localKey.comment || 'SSH key'}</DialogTitle>
          <DialogDescription>Only the public half is shown. The private key stays in its file.</DialogDescription>
        </DialogHeader>
        <dl className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
          <Row label="File">{localKey.path || 'Held by the SSH agent'}</Row>
          <Row label="Type">{localKey.type}</Row>
          <Row label="Fingerprint">{localKey.fingerprint}</Row>
          <Row label="Status">
            <KeyStatus localKey={localKey} />
          </Row>
          <Row label="Used by">{users.map((s) => s.name).join(', ') || 'No server'}</Row>
          <Row label="Public key">{localKey.publicKey}</Row>
        </dl>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="allow-select max-h-32 overflow-y-auto font-mono text-[11px] break-all">{children}</dd>
    </>
  )
}

export function RenameKeyDialog({
  localKey,
  onRenamed,
  onClose,
}: {
  localKey: ServersLocalKey
  onRenamed: () => void
  onClose: () => void
}) {
  const [name, setName] = useState(localKey.name)
  const rename = useMutation({
    mutationFn: () => api.renameLocalSSHKey(localKey.fingerprint, name),
    onSuccess: () => {
      onRenamed()
      onClose()
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    rename.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>Rename key</DialogTitle>
            <DialogDescription>The key file keeps its name.</DialogDescription>
          </DialogHeader>
          <LabeledField label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus disabled={rename.isPending} />
          </LabeledField>
          {rename.error && <ErrorBox message={String(rename.error)} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={rename.isPending || !name.trim()}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
