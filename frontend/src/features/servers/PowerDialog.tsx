import { useState } from 'react'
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
import type { Server } from '@/store/servers'
import { LabeledField } from './parts'

export function PowerDialog({ server, restart, onClose }: { server: Server; restart: boolean; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const verb = restart ? 'Reboot' : 'Shut down'
  const power = useMutation({
    mutationFn: () => (restart ? api.rebootServer(server.id) : api.shutDownServer(server.id)),
    onSuccess: () => {
      toast.success(restart ? `${server.name} is rebooting` : `${server.name} is shutting down`)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !power.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {verb} {server.name}?
          </DialogTitle>
          <DialogDescription>
            {restart
              ? 'Everything running on it stops until it is back.'
              : 'Everything running on it stops. You cannot turn it on again from here.'}
          </DialogDescription>
        </DialogHeader>
        <LabeledField label={`Type ${server.name} to confirm`}>
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={power.isPending}
          />
        </LabeledField>
        {power.error && <ErrorBox message={String(power.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={power.isPending}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => power.mutate()} disabled={power.isPending || typed !== server.name}>
            {power.isPending && <Spinner />}
            {verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
