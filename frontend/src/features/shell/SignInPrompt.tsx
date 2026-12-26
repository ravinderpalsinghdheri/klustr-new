import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { LabeledField } from '@/features/servers/parts'
import { shellApi, type ShellInfo } from './api'
import { needOf } from './state'

export function SignInPrompt({ info, onClose }: { info: ShellInfo; onClose: () => void }) {
  const [secret, setSecret] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const asksKey = needOf(info) === 'hostkey'
  const target = `${info.user}@${info.host}:${info.port}`

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setPending(true)
    try {
      if (asksKey) await shellApi.trustHostKey(info.id, info.hostKey.fingerprint)
      else await shellApi.setSecret(info.id, secret)
      await shellApi.connect(info.id)
      onClose()
    } catch (problem) {
      setError(String(problem))
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(e) => void submit(e)} className="contents">
          <DialogHeader>
            <DialogTitle>{asksKey ? 'Trust this server?' : 'Sign in'}</DialogTitle>
            <DialogDescription>
              {asksKey ? `First connection to ${info.host}. Compare the key with the one on the server.` : `${target}. ${info.problem}`}
            </DialogDescription>
          </DialogHeader>
          {asksKey ? (
            <p className="font-mono text-xs break-all">
              {info.hostKey.type}
              <br />
              {info.hostKey.fingerprint}
            </p>
          ) : (
            <LabeledField
              label={info.needs === 'password' ? 'Password' : 'Key passphrase'}
              note="Kept in memory until the tab is closed. It is never saved to disk."
            >
              <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" autoFocus disabled={pending} />
            </LabeledField>
          )}
          {error && <ErrorBox message={error} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || (!asksKey && !secret)}>
              {asksKey ? 'Trust and connect' : 'Connect'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
