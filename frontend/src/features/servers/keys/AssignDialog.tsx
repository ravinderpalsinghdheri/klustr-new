import { useState } from 'react'
import { ArrowRight, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useServersStore, type Server } from '@/store/servers'
import { HEALTH_TEXT, isReachable } from '../health'
import { PassphraseField } from './AddCredentialDialog'
import { credentialName, signsInWith, type Credential } from './credentials'

const GRID = 'grid grid-cols-[1.25rem_minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,1.6fr)] items-center gap-x-3 px-3'

type Step = 'pick' | 'review' | 'working' | 'done'

export function AssignDialog({ credential, credentials, onClose }: { credential: Credential; credentials: Credential[]; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const groups = useServersStore((s) => s.groups)
  const status = useServersStore((s) => s.status)
  // A key without a file of its own cannot be used by Nemesis, only sent.
  const canUse = !!credential.path && !credential.hardware
  const canInstall = !credential.certPath
  const [picked, setPicked] = useState<string[]>([])
  const [install, setInstall] = useState(canInstall)
  const [use, setUse] = useState(canUse)
  const [passphrase, setPassphrase] = useState('')
  const [step, setStep] = useState<Step>('pick')
  const [results, setResults] = useState<Record<string, string>>({})
  // Kept from before, as the list is loaded again after the change.
  const [before, setBefore] = useState<Record<string, string>>({})

  const name = credentialName(credential)
  const uses = (s: Server) => credential.serverIds.includes(s.id)
  const free = (s: Server) => !(uses(s) && !install)
  const chosen = servers.filter((s) => picked.includes(s.id) && free(s))
  const toggle = (ids: string[]) =>
    setPicked(ids.every((id) => picked.includes(id)) ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])])
  const canTakeKey = (s: Server) => isReachable(status[s.id]) && status[s.id]?.platform === 'linux'
  const offline = install ? chosen.filter((s) => !canTakeKey(s)) : []

  const apply = async () => {
    setBefore(Object.fromEntries(chosen.map((s) => [s.id, signsInWith(s, credentials)])))
    setStep('working')
    const found: Record<string, string> = {}
    await Promise.all(
      chosen.map(async (s) => {
        try {
          // The key has to be on the server before it is the way in.
          if (install) await api.installServerKey(s.id, credential.id)
          if (use) await api.assignServerKey(s.id, credential.id, passphrase)
          found[s.id] = ''
        } catch (e) {
          found[s.id] = String(e)
        }
      }),
    )
    setResults(found)
    setStep('done')
    setPassphrase('')
    if (!use) return
    const store = useServersStore.getState()
    await store.load()
    for (const s of chosen) {
      if (!found[s.id]) void store.check(s.id, store.status[s.id]?.state !== 'disconnected')
    }
  }
  const failed = Object.values(results).filter(Boolean).length
  const busy = step === 'working'

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">Add {name} to servers</DialogTitle>
          <DialogDescription>
            {step === 'pick' && 'Choose the servers. Nothing is changed before you have seen the changes.'}
            {step === 'review' && 'These changes will be made. The private key stays on this computer.'}
            {busy && 'Trying the key on each server…'}
            {step === 'done' && (failed === 0 ? 'Done.' : `${failed} of ${chosen.length} servers failed${use ? ' and keep their sign-in' : ''}.`)}
          </DialogDescription>
        </DialogHeader>

        {step === 'pick' && (
          <>
            <div className="grid gap-2 text-xs">
              {canInstall && (
                <label className="flex items-start gap-2">
                  <Checkbox checked={install} onChange={() => setInstall(!install)} />
                  Add the public key to ~/.ssh/authorized_keys on the server. It has to be online and run Linux.
                </label>
              )}
              {canUse && (
                <label className="flex items-start gap-2">
                  <Checkbox checked={use} onChange={() => setUse(!use)} />
                  Sign in with it from now on. It is tried first, and a server that refuses it keeps its sign-in.
                </label>
              )}
              {!canUse && <p className="text-muted-foreground">Nemesis signs in with this key only through the SSH agent. Edit the server and choose SSH Agent for that.</p>}
            </div>
            {groups.length > 0 && (
              <div role="group" aria-label="Choose a group" className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted-foreground">Whole group:</span>
                {groups.map((g) => {
                  const ids = servers.filter((s) => g.serverIds.includes(s.id) && free(s)).map((s) => s.id)
                  const on = ids.length > 0 && ids.every((id) => picked.includes(id))
                  return (
                    <Button key={g.id} size="xs" variant="outline" aria-pressed={on} disabled={ids.length === 0} className={cn(on && 'border-primary! bg-primary/20!')} onClick={() => toggle(ids)}>
                      {g.name} {ids.length}
                    </Button>
                  )
                })}
              </div>
            )}
            <div className="max-h-72 overflow-y-auto rounded-md border border-border text-xs">
              <Head columns={['Server', 'Address and user', 'Signs in with']} />
              {servers.length === 0 && <p className="px-3 py-6 text-center text-muted-foreground">No servers yet.</p>}
              {servers.map((s) => (
                <label key={s.id} className={cn(GRID, 'cursor-pointer border-b border-border/60 py-1.5 last:border-b-0 hover:bg-muted/50')}>
                  <Checkbox checked={picked.includes(s.id) && free(s)} disabled={!free(s)} onChange={() => toggle([s.id])} />
                  <span className="truncate text-sm">{s.name}</span>
                  <Address server={s} />
                  <span className="truncate text-muted-foreground">{signsInWith(s, credentials)}{uses(s) && ' (this one)'}</span>
                </label>
              ))}
            </div>
          </>
        )}

        {step !== 'pick' && (
          <>
            <ul aria-label="Changes" className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
              {chosen.map((s) => (
                <li key={s.id} className="grid gap-0.5 px-3 py-2">
                  <span className="flex min-w-0 items-center gap-2">
                    {step === 'done' && (results[s.id] ? <X className="size-3.5 shrink-0 text-destructive" /> : <Check className={cn('size-3.5 shrink-0', HEALTH_TEXT.online)} />)}
                    <span className="truncate text-sm font-medium">{s.name}</span>
                    <Address server={s} />
                    {use && (
                      <span className="ml-auto flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-muted-foreground">{before[s.id] ?? signsInWith(s, credentials)}</span>
                        {results[s.id] ? (
                          <span className="shrink-0 font-medium">kept</span>
                        ) : (
                          <>
                            <ArrowRight className="size-3 shrink-0" aria-label="to" />
                            <span className="truncate font-medium">{name}</span>
                          </>
                        )}
                      </span>
                    )}
                  </span>
                  {step === 'review' && install && <span className="text-muted-foreground">The public key will be added to ~/.ssh/authorized_keys.</span>}
                  {results[s.id] && <span role="alert" className="break-words text-destructive">{results[s.id]}</span>}
                </li>
              ))}
            </ul>
            {step === 'review' && (
              <>
                {offline.length > 0 && (
                  <p className={cn('text-xs', HEALTH_TEXT.warning)}>
                    {offline.map((s) => s.name).join(', ')}: not online with Linux, so the public key cannot be added there and nothing is changed.
                  </p>
                )}
                {use && <p className="text-xs text-muted-foreground">Open sessions stay open. New connections use the new sign-in.</p>}
                {use && (credential.encrypted || !credential.added) && (
                  <PassphraseField label="Key passphrase, if it has one" note="Kept in memory until you quit. It is never saved to disk." value={passphrase} onChange={setPassphrase} />
                )}
              </>
            )}
          </>
        )}

        <DialogFooter>
          {step === 'pick' && (
            <>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button disabled={chosen.length === 0 || (!install && !use)} onClick={() => setStep('review')}>Review changes</Button>
            </>
          )}
          {(step === 'review' || busy) && (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setStep('pick')}>Back</Button>
              <Button disabled={busy} onClick={() => void apply()}>
                {busy && <Spinner />}
                Apply to {chosen.length} server{chosen.length === 1 ? '' : 's'}
              </Button>
            </>
          )}
          {step === 'done' && <Button onClick={onClose}>Close</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Head({ columns }: { columns: string[] }) {
  return (
    <div className={cn(GRID, 'sticky top-0 z-10 border-b border-border bg-popover py-1.5 font-medium text-muted-foreground')}>
      <span />
      {columns.map((c) => <span key={c}>{c}</span>)}
    </div>
  )
}

const Address = ({ server: s }: { server: Server }) => (
  <span className="truncate font-mono text-[11px] text-muted-foreground">{s.user}@{s.host}:{s.port}</span>
)
