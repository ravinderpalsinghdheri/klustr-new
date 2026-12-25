import { useState } from 'react'
import { ArrowRight, FolderInput, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ProviderIcon } from '@/features/_shared/providerIcons'
import type { ContextInfo } from '@/lib/api'
import { useUIStore, type ContextGroup } from '@/store/ui'
import { ContextPickList } from './ContextPickList'
import { COLOR_PALETTE } from './contextTagMeta'

// Member changes are saved as they are made, so there is nothing to cancel.
export function GroupDetailsDialog({
  group,
  contexts,
  onConnect,
  onEdit,
  onDelete,
  onClose,
}: {
  group: ContextGroup
  contexts: ContextInfo[]
  onConnect: () => void
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const upsertGroup = useUIStore((s) => s.upsertContextGroup)
  const moveToGroup = useUIStore((s) => s.moveContextToGroup)
  const groups = useUIStore((s) => s.contextGroups)
  const [adding, setAdding] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const otherGroups = groups.filter((g) => g.id !== group.id)
  const available = contexts.filter((c) => !group.contexts.includes(c.name))
  const count = group.contexts.length

  const setMembers = (members: string[]) => upsertGroup({ ...group, contexts: members })
  const togglePicked = (name: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const stopAdding = () => {
    setAdding(false)
    setPicked(new Set())
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2 pr-6">
            <span
              aria-hidden
              className={`size-2.5 shrink-0 rounded-full ${(COLOR_PALETTE[group.color] ?? COLOR_PALETTE.sky).dotClass}`}
            />
            <span className="truncate" title={group.name}>{group.name}</span>
          </DialogTitle>
          <DialogDescription>
            {count} cluster{count === 1 ? '' : 's'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3 py-2">
          <ul aria-label="Members" className="max-h-72 overflow-y-auto rounded-md border border-border">
            {count === 0 && (
              <li className="px-3 py-2 text-xs text-muted-foreground">No clusters in this group.</li>
            )}
            {group.contexts.map((name) => {
              const context = contexts.find((c) => c.name === name)
              return (
                <li
                  key={name}
                  className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0"
                >
                  {context && <ProviderIcon context={context} className="size-3.5 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate" title={name}>{name}</div>
                    <div className="truncate font-mono text-[10px] text-muted-foreground">
                      {context ? context.server : <span className="text-amber-500">missing</span>}
                    </div>
                  </div>
                  {otherGroups.length > 0 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Move ${name} to another group`}
                          title="Move to another group"
                        >
                          <FolderInput />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-w-64">
                        {otherGroups.map((g) => (
                          <DropdownMenuItem key={g.id} onSelect={() => moveToGroup(name, group.id, g.id)}>
                            <span
                              aria-hidden
                              className={`size-2 shrink-0 rounded-full ${(COLOR_PALETTE[g.color] ?? COLOR_PALETTE.sky).dotClass}`}
                            />
                            <span className="truncate">{g.name}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${name} from the group`}
                    title="Remove from the group"
                    onClick={() => setMembers(group.contexts.filter((n) => n !== name))}
                  >
                    <X />
                  </Button>
                </li>
              )
            })}
          </ul>
          {adding ? (
            <section
              aria-label="Add clusters"
              className="flex flex-col gap-1.5 rounded-md border border-border p-3"
            >
              <ContextPickList contexts={available} selected={picked} onToggle={togglePicked} />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={stopAdding}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={picked.size === 0}
                  onClick={() => {
                    setMembers([...group.contexts, ...picked])
                    stopAdding()
                  }}
                >
                  {picked.size > 1 ? `Add ${picked.size} clusters` : 'Add'}
                </Button>
              </div>
            </section>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              disabled={available.length === 0}
              title={available.length === 0 ? 'Every cluster is already in this group' : undefined}
              onClick={() => setAdding(true)}
            >
              <Plus />
              Add Cluster
            </Button>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            className="text-destructive hover:text-destructive sm:mr-auto"
            onClick={onDelete}
          >
            <Trash2 />
            Delete
          </Button>
          <Button variant="ghost" onClick={onEdit}>
            <Pencil />
            Edit
          </Button>
          <Button
            onClick={onConnect}
            disabled={!group.contexts.some((n) => contexts.some((c) => c.name === n))}
          >
            Connect
            <ArrowRight />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
