import {
  Activity, Bell, ChevronRight, DatabaseBackup, DatabaseZap, FileText, HardDrive, LayoutDashboard, Network, PanelLeftClose, PanelLeftOpen, Repeat2,
  TextSearch, type LucideIcon,
} from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarResizeHandle } from '@/features/_shared/SidebarResizeHandle'
import { cn } from '@/lib/utils'
import { isOpen, useDatabasesStore, type DatabasesView } from '@/store/databases'
import { useUIStore } from '@/store/ui'

const ITEMS: { view: DatabasesView; label: string; icon: LucideIcon; countLabel?: string }[] = [
  { view: 'overview', label: 'Overview', icon: LayoutDashboard },
  { view: 'servers', label: 'Database Servers', icon: DatabaseZap, countLabel: 'database servers' },
  { view: 'clusters', label: 'Database Clusters', icon: Network, countLabel: 'clusters' },
  { view: 'analytics', label: 'Performance Analytics', icon: Activity },
  { view: 'queries', label: 'Query Monitoring', icon: TextSearch },
  { view: 'replication', label: 'Replication & High Availability', icon: Repeat2 },
  { view: 'storage', label: 'Storage & Capacity', icon: HardDrive },
  { view: 'alerts', label: 'Alert Center', icon: Bell, countLabel: 'open alerts' },
  { view: 'backups', label: 'Backups & Recovery', icon: DatabaseBackup },
  { view: 'reports', label: 'Reports & Logs', icon: FileText },
]

// Its own entry among the collapsed groups, which the other sidebars share.
const GROUP = 'database-manager'

export function DatabasesSidebar() {
  const mode = useUIStore((s) => s.sidebarMode)
  const width = useUIStore((s) => s.sidebarWidth)
  const setWidth = useUIStore((s) => s.setSidebarWidth)
  const toggleMode = useUIStore((s) => s.toggleSidebarMode)
  const view = useDatabasesStore((s) => s.view)
  const setView = useDatabasesStore((s) => s.setView)
  const servers = useDatabasesStore((s) => s.instances.length)
  const clusters = useDatabasesStore((s) => s.clusters.length)
  const alerts = useDatabasesStore((s) => s.alerts.filter(isOpen).length)
  const counts: Partial<Record<DatabasesView, number>> = { servers, clusters, alerts }
  const icons = mode === 'icons'
  const collapsed = useUIStore((s) => s.collapsedNavGroups.includes(GROUP)) && !icons
  const toggleGroup = useUIStore((s) => s.toggleNavGroup)
  const ToggleIcon = icons ? PanelLeftOpen : PanelLeftClose
  const toggleLabel = icons ? 'Expand sidebar' : 'Collapse sidebar'

  return (
    <aside
      style={icons ? undefined : { width }}
      className={cn('relative flex shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground', icons && 'w-12')}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={toggleMode}
            aria-label={toggleLabel}
            className={cn(
              'flex items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              icons ? 'm-1 size-8 self-center' : 'absolute top-1 right-1 z-10 size-7',
            )}
          >
            <ToggleIcon className="size-4" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          {toggleLabel}
        </TooltipContent>
      </Tooltip>
      <nav aria-label="Databases" className={cn('flex flex-1 flex-col overflow-y-auto', icons ? 'items-center gap-1 p-1' : 'p-3')}>
        {!icons && (
          <button
            type="button"
            onClick={() => toggleGroup(GROUP)}
            aria-expanded={!collapsed}
            className="flex w-full items-center gap-1 px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase hover:text-sidebar-foreground"
          >
            <ChevronRight className={cn('size-3 shrink-0 transition-transform', !collapsed && 'rotate-90')} />
            <span>Databases</span>
          </button>
        )}
        {!collapsed &&
          ITEMS.map(({ view: id, label, icon: Icon, countLabel }) => {
            const active = view === id
            const count = counts[id] ?? 0
            const item = (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                aria-label={icons ? label : undefined}
                title={icons ? undefined : label}
                onClick={() => setView(id)}
                className={cn(
                  'relative flex items-center rounded text-sm text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-ring',
                  icons ? 'size-8 shrink-0 justify-center' : 'gap-2 border-l-2 border-transparent py-1 pr-2 pl-2 text-left',
                  active && (icons ? 'bg-sidebar-accent text-primary hover:text-primary' : 'border-primary bg-sidebar-accent text-sidebar-accent-foreground'),
                )}
              >
                {icons && active && <span aria-hidden className="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r-full bg-primary" />}
                <Icon className="size-4 shrink-0" aria-hidden />
                {!icons && <span className="flex-1 truncate">{label}</span>}
                {!icons && count > 0 && (
                  <span className="text-xs text-muted-foreground tabular-nums" title={`${count} ${countLabel}`}>
                    {count}
                  </span>
                )}
              </button>
            )
            if (!icons) return item
            return (
              <Tooltip key={id}>
                <TooltipTrigger asChild>{item}</TooltipTrigger>
                <TooltipContent side="right" sideOffset={6}>
                  {label}
                </TooltipContent>
              </Tooltip>
            )
          })}
      </nav>
      {!icons && <SidebarResizeHandle width={width} onResize={setWidth} />}
    </aside>
  )
}
