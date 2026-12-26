import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { FolderOpen } from 'lucide-react'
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
import { LabeledField } from './parts'

export function AddKeyDialog({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const add = useMutation({
    mutationFn: () => api.addLocalSSHKey(name, path, passphrase),
    onSuccess: () => {
      onAdded()
      onClose()
    },
  })
  const pending = add.isPending
  const browse = () =>
    api
      .pickPrivateKeyFile()
      .then((picked) => picked && setPath(picked))
      .catch((e) => toast.error('Could not open the file picker', { description: String(e) }))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    add.mutate()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>Add SSH Key</DialogTitle>
            <DialogDescription>
              Lists a private key in OpenSSH or PEM format. The file stays where it is and is not copied.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <LabeledField label="Private key file">
                <Input
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="/home/me/keys/prod.pem"
                  autoFocus
                  spellCheck={false}
                  disabled={pending}
                  className="font-mono text-xs md:text-xs"
                />
              </LabeledField>
            </div>
            <Button type="button" variant="outline" onClick={browse} disabled={pending}>
              <FolderOpen />
              Browse
            </Button>
          </div>
          <LabeledField label="Name">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={path.split(/[\\/]/).pop() || 'Production key'}
              disabled={pending}
            />
          </LabeledField>
          <LabeledField label="Key passphrase, if it has one" note="Used once to read the public key. It is not saved.">
            <Input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              autoComplete="off"
              disabled={pending}
            />
          </LabeledField>
          {add.error && <ErrorBox message={String(add.error)} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !path.trim()}>
              {pending && <Spinner />}
              Add SSH Key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
