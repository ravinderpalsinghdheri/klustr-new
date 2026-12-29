import { Activity, ChevronRight, Download, EthernetPort, FileCode2, Folders, FolderTree, History, KeyRound, PanelLeft, PanelLeftOpen, Server } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarResizeHandle } from '@/features/_shared/SidebarResizeHandle'
import { cn } from '@/lib/utils'
import { useServersStore, type ServersView } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { updateCount } from './health'

const ITEMS: { view: ServersView; label: string; icon: typeof Server; countLabel?: string }[] = [
  { view: 'all', label: 'All servers', icon: Server, countLabel: 'servers' },
  { view: 'groups', label: 'Server Groups', icon: Folders, countLabel: 'groups' },
  { view: 'files', label: 'File manager', icon: FolderTree },
  { view: 'services', label: 'Services', icon: Activity, countLabel: 'failed services' },
  { view: 'updates', label: 'Updates', icon: Download, countLabel: 'updates waiting' },
  { view: 'telnet', label: 'Telnet', icon: EthernetPort },
  { view: 'runbooks', label: 'Runbooks', icon: FileCode2 },
  { view: 'keys', label: 'Keys and access', icon: KeyRound },
  { view: 'logs', label: 'Logs', icon: History },
]

// Its own entry among the collapsed groups, which the cluster sidebar shares.
const GROUP = 'server-manager'

export function ServersSidebar() {
  const mode = useUIStore((s) => s.sidebarMode)
  const width = useUIStore((s) => s.sidebarWidth)
  const setWidth = useUIStore((s) => s.setSidebarWidth)
  const toggleMode = useUIStore((s) => s.toggleSidebarMode)
  const view = useServersStore((s) => s.view)
  const setView = useServersStore((s) => s.setView)
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const updates = useServersStore((s) => s.updates)
  const groupCount = useServersStore((s) => s.groups.length)
  const counts: Partial<Record<ServersView, number>> = {
    all: servers.length,
    groups: groupCount,
    services: servers.reduce((n, s) => n + (status[s.id]?.failed.length ?? 0), 0),
    updates: servers.reduce((n, s) => n + updateCount(updates[s.id]), 0),
  }
  const icons = mode === 'icons'
  const collapsed = useUIStore((s) => s.collapsedNavGroups.includes(GROUP)) && !icons
  const toggleGroup = useUIStore((s) => s.toggleNavGroup)
  const ToggleIcon = icons ? PanelLeftOpen : PanelLeft
  const toggleLabel = icons ? 'Expand sidebar' : 'Collapse sidebar'

  return (
    <aside
      style={icons ? undefined : { width }}
      className={cn(
        'relative flex shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground',
        icons && 'w-12',
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={toggleMode}
            aria-label={toggleLabel}
            className={cn(
              'flex items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              icons ? 'm-1 size-8 self-center' : 'absolute right-5 top-5 z-10 size-8',
            )}
          >
            <ToggleIcon className="size-4" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          {toggleLabel}
        </TooltipContent>
      </Tooltip>
      <nav aria-label="Servers" className={cn('flex flex-1 flex-col overflow-y-auto', icons ? 'items-center gap-1 p-1' : 'gap-1 p-3')}>
        {!icons && (
          <button
            type="button"
            onClick={() => toggleGroup(GROUP)}
            aria-expanded={!collapsed}
            className="mt-2 mb-3 flex h-8 w-full shrink-0 items-center gap-1 px-3 text-sm text-muted-foreground hover:text-sidebar-foreground"
          >
            <span>Servers</span>
            {collapsed && <ChevronRight className="size-3.5 shrink-0" />}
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
                onClick={() => setView(id)}
                className={cn(
                  'relative flex items-center rounded text-sm text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-ring',
                  icons ? 'size-8 shrink-0 justify-center' : 'h-[37px] shrink-0 gap-3 rounded-lg px-3 text-left',
                  active && (icons ? 'bg-sidebar-accent text-primary hover:text-primary' : 'bg-primary/15 font-medium text-sidebar-accent-foreground hover:bg-primary/20'),
                )}
              >
                {icons && active && (
                  <span aria-hidden className="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r-full bg-primary" />
                )}
                <Icon className={cn('size-4 shrink-0', !icons && (active ? 'text-primary' : 'text-muted-foreground'))} aria-hidden />
                {!icons && <span className="flex-1 truncate">{label}</span>}
                {!icons && count > 0 && (
                  <span className={cn('text-[13px] tabular-nums', active ? 'text-primary' : 'text-muted-foreground')} title={`${count} ${countLabel}`}>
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
