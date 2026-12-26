import { useState } from 'react'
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
import { useServersStore, type ServerGroup } from '@/store/servers'
import { EXAMPLE_GROUPS } from './groups'
import { LabeledField, ServerPicker } from './parts'
import { SuggestInput } from './SuggestInput'

// Creates a group, with its first servers, or renames and describes one. It is
// no form: it also opens on top of one, which would be sent along with it.
export function GroupDialog({
  group,
  pickServers = true,
  onSaved,
  onClose,
}: {
  group: ServerGroup | null
  pickServers?: boolean
  onSaved?: (group: ServerGroup) => void
  onClose: () => void
}) {
  const servers = useServersStore((s) => s.servers)
  const groups = useServersStore((s) => s.groups)
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')
  const [picked, setPicked] = useState<string[]>([])
  const save = useMutation({
    mutationFn: () => api.saveServerGroup({ id: group?.id ?? '', name, description, serverIds: picked }),
    onSuccess: async (saved) => {
      await useServersStore.getState().loadGroups()
      onSaved?.(saved)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{group ? 'Edit group' : 'Create group'}</DialogTitle>
          <DialogDescription>A group only sorts servers. It never changes them or their connections.</DialogDescription>
        </DialogHeader>
        <LabeledField label="Group name">
          <SuggestInput
            label="Group name"
            options={EXAMPLE_GROUPS.filter((e) => !groups.some((g) => g.name.toLowerCase() === e.toLowerCase()))}
            value={name}
            onChange={setName}
            placeholder="Production"
            disabled={save.isPending}
          />
        </LabeledField>
        <LabeledField label="Description (optional)">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} disabled={save.isPending} />
        </LabeledField>
        {!group && pickServers && servers.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Servers</span>
            <ServerPicker servers={servers} selected={picked} onChange={setPicked} />
          </div>
        )}
        {save.error && <ErrorBox message={String(save.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim()}>
            {save.isPending && <Spinner />}
            {group ? 'Save' : 'Create group'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AddServersDialog({ group, onClose }: { group: ServerGroup; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const [picked, setPicked] = useState<string[]>([])
  const add = useMutation({
    mutationFn: () => api.addServersToGroup(group.id, picked),
    onSuccess: async () => {
      await useServersStore.getState().loadGroups()
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !add.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add servers to {group.name}</DialogTitle>
          <DialogDescription>Servers keep the other groups they are in.</DialogDescription>
        </DialogHeader>
        {servers.length === 0 ? (
          <p className="text-xs text-muted-foreground">No servers yet. Add one under All servers.</p>
        ) : (
          <ServerPicker servers={servers} selected={picked} onChange={setPicked} assigned={group.serverIds} />
        )}
        {add.error && <ErrorBox message={String(add.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} disabled={add.isPending || picked.length === 0}>
            {add.isPending && <Spinner />}
            {picked.length > 0 ? `Add ${picked.length} server${picked.length === 1 ? '' : 's'}` : 'Add servers'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
