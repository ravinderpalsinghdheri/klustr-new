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
import { cn } from '@/lib/utils'
import { useServersStore, type ServerGroup } from '@/store/servers'
import { ENVIRONMENTS, GROUP_ICONS } from './groups'
import { OptionSelect } from './OptionSelect'
import { LabeledField, ServerPicker } from './parts'

const NONE = 'none'
const CUSTOM = 'custom'

function environmentChoice(environment: string) {
  if (!environment) return NONE
  return ENVIRONMENTS.some((e) => e.id === environment) ? environment : CUSTOM
}

// Creates a group or changes one, its servers included. It is no form: it also
// opens on top of one, which would be sent along with it.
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
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')
  const [picked, setPicked] = useState<string[]>(group?.serverIds ?? [])
  const [choice, setChoice] = useState(() => environmentChoice(group?.environment ?? ''))
  const [custom, setCustom] = useState(choice === CUSTOM ? (group?.environment ?? '') : '')
  const [icon, setIcon] = useState(group?.icon ?? '')
  const environment = choice === NONE ? '' : choice === CUSTOM ? custom : choice
  const save = useMutation({
    mutationFn: () => api.saveServerGroup({ id: group?.id ?? '', name, description, serverIds: picked, environment, icon }),
    onSuccess: async (saved) => {
      await useServersStore.getState().loadGroups()
      onSaved?.(saved)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{group ? 'Edit group' : 'Create group'}</DialogTitle>
          <DialogDescription>A group only sorts servers. It never changes them or their connections.</DialogDescription>
        </DialogHeader>
        <LabeledField label="Group name">
          <Input
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Production"
            disabled={save.isPending}
          />
        </LabeledField>
        <LabeledField label="Description (optional)">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} disabled={save.isPending} />
        </LabeledField>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Environment</span>
            <OptionSelect
              label="Environment"
              options={[{ id: NONE, label: 'Not set' }, ...ENVIRONMENTS, { id: CUSTOM, label: 'Custom' }]}
              value={choice}
              onChange={setChoice}
              disabled={save.isPending}
            />
            {choice === CUSTOM && (
              <Input
                aria-label="Custom environment"
                autoComplete="off"
                maxLength={32}
                placeholder="Demo"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                disabled={save.isPending}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Icon</span>
            <div role="group" aria-label="Icon" className="flex gap-1">
              {GROUP_ICONS.map(({ id, label, icon: Icon }) => (
                <Button
                  key={id}
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={label}
                  title={label}
                  aria-pressed={icon === id}
                  className={cn(icon === id ? 'bg-primary/20 text-primary ring-1 ring-primary/40' : 'text-muted-foreground')}
                  onClick={() => setIcon(id)}
                  disabled={save.isPending}
                >
                  <Icon />
                </Button>
              ))}
            </div>
          </div>
        </div>
        {pickServers && servers.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {group ? 'Servers. One you untick leaves the group and stays in All servers.' : 'Servers (optional)'}
            </span>
            <ServerPicker servers={servers} selected={picked} onChange={setPicked} />
          </div>
        )}
        {save.error && <ErrorBox message={String(save.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim() || (choice === CUSTOM && !custom.trim())}>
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
