import { TerminalToggle } from '@/features/_shared/TerminalToggle'
import { useTerminalStore } from '@/store/terminals'

export function TerminalButton() {
  const open = useTerminalStore((s) => s.drawerOpen)
  const count = useTerminalStore((s) => s.tabs.length)
  const toggle = useTerminalStore((s) => s.toggleDrawer)
  return (
    <TerminalToggle open={open} count={count} label="Toggle terminal panel" hint="Toggle terminal (Cmd/Ctrl+`)" onToggle={toggle} />
  )
}
