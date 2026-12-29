import { useState, type FormEvent } from 'react'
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
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import { useServersStore, type Server } from '@/store/servers'
import { GroupPicker } from './GroupPicker'
import { groupsOf } from './groups'
import { LabeledField } from './parts'
import { EMPTY_SIGN_IN, needsSignIn, type SignIn } from './signIn'
import { SignInFields } from './SignInFields'
import { SuggestInput } from './SuggestInput'

const ROLES = ['Web server', 'Database', 'Load balancer', 'CI runner', 'Backup', 'Control plane', 'Worker']

export function ServerDialog({ server, onClose }: { server: Server | null; onClose: () => void }) {
  const [name, setName] = useState(server?.name ?? '')
  const [host, setHost] = useState(server?.host ?? '')
  const [before] = useState(() => (server ? groupsOf(useServersStore.getState().groups, server.id).map((g) => g.id) : []))
  const [groupIds, setGroupIds] = useState(before)
  const [role, setRole] = useState(server?.role ?? '')
  const [tags, setTags] = useState(server?.tags.join(', ') ?? '')
  const [signIn, setSignIn] = useState<SignIn>(
    server
      ? { user: server.user, port: String(server.port), auth: server.auth, keyPath: server.keyPath, certPath: server.certPath ?? '', secret: '' }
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
        certPath: signIn.certPath,
        role,
        tags: tags.split(','),
      }
      if (!server) return api.addServer(next, signIn.secret)
      const saved = await api.updateServer(next)
      if (signIn.secret) await api.setServerSecret(saved.id, signIn.secret)
      return saved
    },
    onSuccess: async (saved) => {
      if (groupIds !== before) {
        // The server itself is saved by now, so this must not look like a failure to save it.
        await api
          .setServerGroups(saved.id, groupIds)
          .catch((e) => toast.error(`${saved.name} is saved, but not its groups`, { description: String(e) }))
      }
      const store = useServersStore.getState()
      // Editing the name or tags of a disconnected server does not connect to it.
      const disconnected = store.status[saved.id]?.state === 'disconnected'
      if (server) store.forgetReadings(saved.id)
      await store.load()
      store.select(saved.id)
      void store.check(saved.id, !disconnected)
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
            {server && needsSignIn(server) && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                The SSH key of this server was removed. Choose how to sign in from now on.
              </p>
            )}
            <SignInFields value={signIn} onChange={setSignIn} disabled={pending} />
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Groups</span>
                <GroupPicker selected={groupIds} onChange={setGroupIds} disabled={pending} />
              </div>
              <LabeledField label="Role">
                <SuggestInput label="Role" options={ROLES} value={role} onChange={setRole} placeholder="Database" disabled={pending} />
              </LabeledField>
            </div>
            <LabeledField label="Tags, separated by commas">
              <Input value={tags} onChange={(e) => setTags(e.target.value)} disabled={pending} />
            </LabeledField>
          </div>
          {save.error && <ErrorBox message={String(save.error)} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={
                pending || !host.trim() || !signIn.user.trim() || (signIn.auth === 'key' && !signIn.keyPath)
              }>
              {pending && <Spinner />}
              {server ? 'Save' : 'Add server'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
