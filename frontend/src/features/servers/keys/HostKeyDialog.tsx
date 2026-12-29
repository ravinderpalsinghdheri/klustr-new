import { useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { api, type ServersHostKeyInfo } from '@/lib/api'
import { formatTimestamp } from '@/lib/time'
import { useServersStore, type Server } from '@/store/servers'
import { Fact, Facts } from './CredentialDialogs'
import { HOST_KEY_STATUS } from './credentials'

const when = (at: string) => (at ? formatTimestamp(at) : 'N/A')

export function HostKeyDialog({ server, info, onChanged, onForget, onClose }: {
  server: Server
  info: ServersHostKeyInfo
  onChanged: () => void
  onForget: () => void
  onClose: () => void
}) {
  const [verified, setVerified] = useState<ServersHostKeyInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null)
  const shown = verified ?? info
  const status = HOST_KEY_STATUS[shown.status]
  const changed = shown.status === 'changed'
  const offered = shown.status === 'none' && shown.offered.fingerprint ? shown.offered : null

  const run = async (what: () => Promise<string>) => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ text: await what(), bad: false })
    } catch (e) {
      setMessage({ text: String(e), bad: true })
    }
    setBusy(false)
    onChanged()
  }
  const verify = () =>
    run(async () => {
      const now = await api.verifyServerHostKey(server.id)
      setVerified(now)
      if (now.status === 'verified') return 'The server showed the key on record.'
      return now.status === 'none' ? 'No key is on record. Compare the one the server showed before you trust it.' : ''
    })
  const trust = (fingerprint: string) =>
    run(async () => {
      await api.trustServerHostKey(server.id, fingerprint)
      setVerified(await api.verifyServerHostKey(server.id))
      void useServersStore.getState().check(server.id, true)
      return 'The key is on record now.'
    })

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">Host key of {server.name}</DialogTitle>
          <DialogDescription>The server proves with it that it is the same server. It is not one of your credentials.</DialogDescription>
        </DialogHeader>
        {changed && (
          <div role="alert" className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <p>
              The server showed another key than the one on record. It was reinstalled, or something is impersonating it. Nemesis does not
              connect. If you know the reason, forget the old key and confirm the new one on the next connection.
            </p>
          </div>
        )}
        <Facts>
          <Fact label="Host" mono>{shown.host}</Fact>
          <Fact label="Status"><span className={status?.tone}>{status?.text ?? shown.status}</span></Fact>
          {shown.keys.map((k) => <Fact key={k.fingerprint} label="On record" mono>{k.type} {k.fingerprint}</Fact>)}
          {(changed || offered) && <Fact label="Shown now" mono>{shown.offered.type} {shown.offered.fingerprint}</Fact>}
          <Fact label="First seen">{when(shown.firstSeen)}</Fact>
          <Fact label="Last verified">{when(shown.lastVerified)}</Fact>
          {shown.keys.length > 0 && !shown.own && <Fact label="Kept in">Your own ~/.ssh/known_hosts, which Nemesis only reads</Fact>}
        </Facts>
        {message?.text && <p role="status" className={message.bad ? 'text-xs break-words text-destructive' : 'text-xs text-muted-foreground'}>{message.text}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy || shown.keys.length === 0} onClick={onForget}>Forget Host Key</Button>
          {offered && <Button variant="outline" disabled={busy} onClick={() => void trust(offered.fingerprint)}>Trust this key</Button>}
          <Button disabled={busy} onClick={() => void verify()}>
            {busy && <Spinner />}
            Verify Host Key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
