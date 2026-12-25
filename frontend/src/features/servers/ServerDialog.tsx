import { useState, type FormEvent } from 'react'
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
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import { useServersStore, type Server } from '@/store/servers'
import { LabeledField } from './parts'
import { EMPTY_SIGN_IN, type SignIn } from './signIn'
import { SignInFields } from './SignInFields'

const ROLES = ['Web server', 'Database', 'Load balancer', 'CI runner', 'Backup', 'Control plane', 'Worker']

export function ServerDialog({ server, onClose }: { server: Server | null; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const [name, setName] = useState(server?.name ?? '')
  const [host, setHost] = useState(server?.host ?? '')
  const [group, setGroup] = useState(server?.group ?? '')
  const [role, setRole] = useState(server?.role ?? '')
  const [tags, setTags] = useState(server?.tags.join(', ') ?? '')
  const [signIn, setSignIn] = useState<SignIn>(
    server
      ? { user: server.user, port: String(server.port), auth: server.auth, keyPath: server.keyPath, secret: '' }
      : EMPTY_SIGN_IN,
  )

  const save = useMutation({
    mutationFn: async () => {
      const next: Server = {
        id: server?.id ?? '',
        name,
        host,
        port: Number(signIn.port || 22),
        user: signIn.user,
        auth: signIn.auth,
        keyPath: signIn.keyPath,
        group,
        role,
        tags: tags.split(','),
        nodeContext: server?.nodeContext ?? '',
        nodeName: server?.nodeName ?? '',
      }
      if (!server) return (await api.addServers([next], signIn.secret))[0]
      const saved = await api.updateServer(next)
      if (signIn.secret) await api.setServerSecret(saved.id, signIn.secret)
      return saved
    },
    onSuccess: async (saved) => {
      const store = useServersStore.getState()
      if (server) store.forgetReadings(saved.id)
      await store.load()
      store.select(saved.id)
      void store.check(saved.id, true)
      onClose()
    },
  })
  const pending = save.isPending
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>{server ? 'Edit server' : 'Add server'}</DialogTitle>
            <DialogDescription>
              Connects over SSH. Nothing is installed on the server. Windows needs its OpenSSH Server feature.
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 flex max-h-[65vh] min-w-0 flex-col gap-3 overflow-y-auto px-4 py-1">
            <LabeledField label="Host name or IP address">
              <Input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="10.0.2.10"
                autoFocus
                spellCheck={false}
                disabled={pending}
                className="font-mono text-xs md:text-xs"
              />
            </LabeledField>
            <LabeledField label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={host || 'db-01'} disabled={pending} />
            </LabeledField>
            <SignInFields value={signIn} onChange={setSignIn} disabled={pending} />
            <div className="grid grid-cols-2 gap-3">
              <LabeledField label="Group">
                <Input value={group} onChange={(e) => setGroup(e.target.value)} list="server-groups" placeholder="Production" disabled={pending} />
              </LabeledField>
              <LabeledField label="Role">
                <Input value={role} onChange={(e) => setRole(e.target.value)} list="server-roles" placeholder="Database" disabled={pending} />
              </LabeledField>
            </div>
            <datalist id="server-groups">
              {[...new Set(servers.map((s) => s.group).filter(Boolean))].map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
            <datalist id="server-roles">
              {ROLES.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            <LabeledField label="Tags, separated by commas">
              <Input value={tags} onChange={(e) => setTags(e.target.value)} disabled={pending} />
            </LabeledField>
          </div>
          {save.error && <ErrorBox message={String(save.error)} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !host.trim() || !signIn.user.trim()}>
              {pending && <Spinner />}
              {server ? 'Save' : 'Add server'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
