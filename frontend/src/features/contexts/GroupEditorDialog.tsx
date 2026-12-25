import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { ContextInfo } from '@/lib/api'
import type { ContextGroup, TagColor } from '@/store/ui'
import { ContextPickList } from './ContextPickList'
import { COLOR_PALETTE, TAG_COLOR_ORDER } from './contextTagMeta'

export function GroupEditorDialog({
  group,
  contexts,
  onCancel,
  onSave,
}: {
  group: ContextGroup
  contexts: ContextInfo[]
  onCancel: () => void
  onSave: (group: ContextGroup) => void
}) {
  const [name, setName] = useState(group.name)
  const [members, setMembers] = useState<Set<string>>(() => new Set(group.contexts))
  const [color, setColor] = useState<TagColor>(group.color)
  const isNew = group.name.length === 0
  const trimmed = name.trim()
  const canSave = trimmed.length > 0

  const toggleMember = (n: string) => {
    setMembers((prev) => {
      const next = new Set(prev)
      if (next.has(n)) next.delete(n)
      else next.add(n)
      return next
    })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isNew ? 'New group' : 'Edit group'}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 py-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">Name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. prod, staging-fleet"
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">Color</label>
            <div className="flex flex-wrap items-center gap-1.5">
              {TAG_COLOR_ORDER.map((c) => {
                const palette = COLOR_PALETTE[c]
                const selected = c === color
                return (
                  <button
                    key={c}
                    type="button"
                    aria-label={c}
                    title={c}
                    onClick={() => setColor(c)}
                    className={[
                      'inline-flex size-5 items-center justify-center rounded-full transition-transform',
                      palette.dotClass,
                      selected
                        ? 'scale-110 ring-2 ring-offset-2 ring-ring ring-offset-background'
                        : 'hover:scale-105',
                    ].join(' ')}
                  />
                )
              })}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-muted-foreground">
                Members ({members.size})
              </label>
              <span className="text-[10px] text-muted-foreground">Pick at least 1, or add later</span>
            </div>
            <ContextPickList contexts={contexts} selected={members} onToggle={toggleMember} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            <X className="size-3.5" />
            Cancel
          </Button>
          <Button
            disabled={!canSave}
            onClick={() =>
              onSave({
                id: group.id,
                name: trimmed,
                contexts: [...members],
                color,
              })
            }
          >
            <Check className="size-3.5" />
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
