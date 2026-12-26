import { Database } from 'lucide-react'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppVersionLink } from '@/features/_shared/AppVersionLink'
import { ReadOnlyToggle } from '@/features/_shared/ReadOnlyToggle'
import { ThemePicker } from '@/features/_shared/ThemePicker'
import { WorkspaceSwitch } from '@/features/servers/WorkspaceSwitch'
import { DedicatedShellButton } from '@/features/shell/DedicatedShellButton'

export function DatabasesApp() {
  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight">Infrastructure</span>
            <WorkspaceSwitch />
          </div>
          <div className="flex items-center gap-1">
            <DedicatedShellButton />
            <ReadOnlyToggle />
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            <ThemePicker />
          </div>
        </header>
        <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center">
          <Database aria-hidden className="size-8 text-muted-foreground" />
          <h1 className="text-sm font-medium">Databases</h1>
          <p className="text-xs text-muted-foreground">Database monitoring is not available yet.</p>
        </main>
        <footer className="flex h-6 shrink-0 items-center justify-end border-t border-border bg-background px-3 text-[10px] text-muted-foreground">
          <AppVersionLink />
        </footer>
        <Toaster position="bottom-right" />
      </div>
    </TooltipProvider>
  )
}
