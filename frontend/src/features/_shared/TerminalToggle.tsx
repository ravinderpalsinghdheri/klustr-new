import { SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type Props = { open: boolean; count: number; label: string; hint: string; onToggle: () => void }

export function TerminalToggle({ open, count, label, hint, onToggle }: Props) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={label}
          onClick={onToggle}
          className={open ? 'text-foreground' : 'text-muted-foreground'}
        >
          <SquareTerminal />
          <span className="text-xs">{count > 0 ? `${count} terminal${count === 1 ? '' : 's'}` : 'Terminal'}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{hint}</TooltipContent>
    </Tooltip>
  )
}
