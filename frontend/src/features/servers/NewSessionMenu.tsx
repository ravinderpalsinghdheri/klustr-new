import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { canOpenShell } from './health'

export function NewSessionMenu({ onClosed }: { onClosed: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const openSession = useServersStore((s) => s.openSession)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const reachable = servers.filter((s) => canOpenShell(status[s.id]))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-1 shrink-0"
          aria-label="New session"
          title={readOnly ? 'Off in read-only mode: a shell can change anything' : 'New session'}
          disabled={reachable.length === 0 || readOnly}
        >
          <Plus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-80 w-auto"
        onCloseAutoFocus={(e) => {
          // Back on the button, the first space typed would open the menu again.
          e.preventDefault()
          onClosed()
        }}
      >
        {reachable.map((s) => (
          <DropdownMenuItem key={s.id} onSelect={() => openSession(s.id)}>
            {s.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
