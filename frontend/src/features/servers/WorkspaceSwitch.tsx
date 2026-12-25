import { useUIStore, type Workspace } from '@/store/ui'
import { cn } from '@/lib/utils'

const OPTIONS: { id: Workspace; label: string }[] = [
  { id: 'cluster', label: 'Cluster' },
  { id: 'servers', label: 'Servers' },
]

export function WorkspaceSwitch() {
  const workspace = useUIStore((s) => s.workspace)
  const setWorkspace = useUIStore((s) => s.setWorkspace)
  return (
    <div
      role="group"
      aria-label="Workspace"
      className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
    >
      {OPTIONS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={workspace === id}
          onClick={() => setWorkspace(id)}
          className={cn(
            'h-full rounded-md px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            workspace === id
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
