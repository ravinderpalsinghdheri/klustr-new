import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ServersLocalKey } from '@/lib/api'
import { useServersStore, type Server } from '@/store/servers'
import { isReachable } from './health'
import { LabeledField, ServerPicker } from './parts'

export function InstallKeyDialog({ localKey, onClose }: { localKey: ServersLocalKey; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const [copy, setCopy] = useState(true)
  const [use, setUse] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const targets = copy
    ? servers.filter((s) => isReachable(status[s.id]) && status[s.id]?.platform === 'linux')
    : servers
  const chosen = targets.filter((s) => picked.includes(s.id))

  const apply = useMutation({
    mutationFn: async () => {
      const one = async (server: Server) => {
        // The key has to be on the server before it is the only way in.
        if (copy) await api.installServerKey(server.id, localKey.fingerprint)
        if (!use) return
        await api.updateServer({ ...server, auth: 'key', keyPath: localKey.path })
        if (passphrase) await api.setServerSecret(server.id, passphrase)
      }
      const results = await Promise.allSettled(chosen.map(one))
      if (use) {
        const store = useServersStore.getState()
        await store.load()
        results.forEach((r, i) => {
          if (r.status !== 'fulfilled') return
          store.forgetReadings(chosen[i].id)
          void store.check(chosen[i].id, true)
        })
      }
      const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${chosen[i].name}: ${String(r.reason)}`] : []))
      if (failed.length > 0) throw new Error(failed.join('\n'))
      return chosen.length
    },
    onSuccess: (count) => {
      const where = `${count} server${count === 1 ? '' : 's'}`
      toast.success(copy ? `Added the key to ${where}` : `${where} now sign${count === 1 ? 's' : ''} in with the key`)
      onClose()
    },
  })
  const pending = apply.isPending

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add key to servers</DialogTitle>
          <DialogDescription>Whoever holds the private key can sign in to a server that has its public key.</DialogDescription>
        </DialogHeader>
        <p className="font-mono text-[11px] break-all text-muted-foreground">{localKey.fingerprint}</p>
        <label className="flex items-start gap-2 text-xs">
          <Checkbox checked={copy} onChange={() => setCopy(!copy)} disabled={pending} />
          Add the public key to ~/.ssh/authorized_keys on the server. It has to be online and run Linux.
        </label>
        {localKey.path && (
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={use} onChange={() => setUse(!use)} disabled={pending} />
            Sign in with this key from now on. Open SSH sessions to the server close.
          </label>
        )}
        {use && (
          <LabeledField label="Key passphrase, if it has one" note="Kept in memory until you quit. It is never saved to disk.">
            <Input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              autoComplete="off"
              disabled={pending}
            />
          </LabeledField>
        )}
        {targets.length === 0 ? (
          <p className="text-xs text-muted-foreground">{copy ? 'No Linux server is online.' : 'No servers yet.'}</p>
        ) : (
          <ServerPicker servers={targets} selected={chosen.map((s) => s.id)} onChange={setPicked} />
        )}
        {apply.error && <ErrorBox message={apply.error.message} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => apply.mutate()} disabled={pending || chosen.length === 0 || (!copy && !use)}>
            {pending && <Spinner />}
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
