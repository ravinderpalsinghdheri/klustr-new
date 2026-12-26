import { useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useServersStore } from '@/store/servers'
import { GroupDialog } from './GroupDialogs'
import { UNGROUPED } from './groups'
import { CHOSEN, MENU } from './menuStyle'

// Chooses the groups of one server. The menu stays open for a second choice.
export function GroupPicker({
  selected,
  onChange,
  disabled,
  size,
  className,
}: {
  selected: string[]
  onChange: (groupIds: string[]) => void
  disabled?: boolean
  size?: 'sm'
  className?: string
}) {
  const groups = useServersStore((s) => s.groups)
  const [creating, setCreating] = useState(false)
  const names = groups.filter((g) => selected.includes(g.id)).map((g) => g.name).join(', ')
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size={size}
            aria-label={`Groups: ${names || UNGROUPED}`}
            title={names || undefined}
            disabled={disabled}
            className={cn('min-w-0 justify-between', className)}
          >
            <span className={cn('truncate', !names && 'text-muted-foreground')}>{names || UNGROUPED}</span>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className={MENU}>
          {groups.map((g) => {
            const on = selected.includes(g.id)
            return (
              <DropdownMenuCheckboxItem
                key={g.id}
                checked={on}
                disabled={disabled}
                className={cn(on && `${CHOSEN} focus:bg-primary/30`)}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={() => onChange(on ? selected.filter((id) => id !== g.id) : [...selected, g.id])}
              >
                <span className="truncate">{g.name}</span>
              </DropdownMenuCheckboxItem>
            )
          })}
          {groups.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <Plus />
            Create group
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {creating && (
        <GroupDialog
          group={null}
          pickServers={false}
          onSaved={(g) => onChange([...selected, g.id])}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  )
}
