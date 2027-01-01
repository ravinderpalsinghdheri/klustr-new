import { SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// text is what the button says, which depends on what its workspace opens.
type Props = { open: boolean; text: string; label: string; hint: string; onToggle: () => void }

export function TerminalToggle({ open, text, label, hint, onToggle }: Props) {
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
          <span className="text-xs">{text}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{hint}</TooltipContent>
    </Tooltip>
  )
}
