import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { LabeledField } from '@/features/servers/parts'
import { AUTH_LABELS, EMPTY_SIGN_IN, needsSignIn, type SignIn } from '@/features/servers/signIn'
import { SignInFields } from '@/features/servers/SignInFields'
import type { ServersServer } from '@/lib/api'
import { useSSHKeys } from '@/store/sshKeys'
import { shellApi } from './api'
import { readAutoReconnect, useShellStore } from './store'

const MANUAL = 'manual'

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [saved, setSaved] = useState<ServersServer[]>([])
  const [choice, setChoice] = useState(MANUAL)
  const [host, setHost] = useState('')
  const [signIn, setSignIn] = useState<SignIn>(EMPTY_SIGN_IN)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const { credentials } = useSSHKeys()
  // Removing a key also changes the servers that used it.
  useEffect(() => {
    let cancelled = false
    shellApi
      .listSavedServers()
      .then((list) => !cancelled && setSaved(list))
      // Connecting by hand works without the list.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [credentials])
  const server = saved.find((s) => s.id === choice)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setPending(true)
    setError('')
    try {
      const auto = readAutoReconnect()
      const info = server
        ? await shellApi.openSavedSession(server.id, auto)
        : await shellApi.openSession(
            {
              id: '', name: '', host, port: Number(signIn.port || 22), user: signIn.user,
              auth: signIn.auth, keyPath: signIn.keyPath, certPath: signIn.certPath, role: '', tags: [],
            },
            signIn.secret,
            auto,
          )
      useShellStore.getState().add(info)
      onClose()
    } catch (problem) {
      setError(String(problem))
      setPending(false)
    }
  }
  const ready = server ? !needsSignIn(server) : (host.trim() && signIn.user.trim() && (signIn.auth !== 'key' || signIn.keyPath))

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(e) => void submit(e)} className="contents">
          <DialogHeader>
            <DialogTitle>New SSH session</DialogTitle>
            <DialogDescription>
              Opens a connection of its own. A server entered here is not added to the Servers list.
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 flex max-h-[65vh] min-w-0 flex-col gap-3 overflow-y-auto px-4 py-1">
            {saved.length > 0 && (
              <LabeledField label="Server">
                <OptionSelect
                  label="Server"
                  className="w-full"
                  options={[
                    { id: MANUAL, label: 'Enter a server' },
                    ...saved.map((s) => ({ id: s.id, label: `${s.name} (${s.host})` })),
                  ]}
                  value={choice}
                  onChange={setChoice}
                  disabled={pending}
                />
              </LabeledField>
            )}
            {server ? (
              <>
                <p className="font-mono text-xs text-muted-foreground">
                  {server.user}@{server.host}:{server.port}, {AUTH_LABELS[server.auth] ?? server.auth}
                </p>
                {needsSignIn(server) && (
                  <p className="text-xs text-destructive">The SSH key of this server was removed. Edit it in Servers and choose how to sign in.</p>
                )}
              </>
            ) : (
              <>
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
                <SignInFields value={signIn} onChange={setSignIn} disabled={pending} />
              </>
            )}
          </div>
          {error && <ErrorBox message={error} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !ready}>
              Connect
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
