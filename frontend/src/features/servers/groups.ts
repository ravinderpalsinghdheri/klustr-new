import { Box, Cloud, Database, Folder, Globe, Server as ServerIcon, type LucideIcon } from 'lucide-react'
import type { Server, ServerGroup, ServerStatus } from '@/store/servers'
import { matchesFilter, serverHealth, type HealthKind, type StatusFilter } from './health'

// The IDs are those of groupIcons in Go.
export const GROUP_ICONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: '', label: 'Folder', icon: Folder },
  { id: 'server', label: 'Server', icon: ServerIcon },
  { id: 'database', label: 'Database', icon: Database },
  { id: 'globe', label: 'Web', icon: Globe },
  { id: 'box', label: 'Containers', icon: Box },
  { id: 'cloud', label: 'Cloud', icon: Cloud },
]

export const ENVIRONMENTS = [
  { id: 'production', label: 'Production' },
  { id: 'staging', label: 'Staging' },
  { id: 'development', label: 'Development' },
  { id: 'testing', label: 'Testing' },
]
// Any other environment is a name of the user's own.
export const environmentLabel = (environment: string) => ENVIRONMENTS.find((e) => e.id === environment)?.label ?? environment

export const UNGROUPED = 'Ungrouped'

export const groupsOf = (groups: ServerGroup[], serverId: string) => groups.filter((g) => g.serverIds.includes(serverId))

// The names of a server's groups, '' when it is in none.
export const groupNames = (groups: ServerGroup[], serverId: string) =>
  groupsOf(groups, serverId).map((g) => g.name).join(', ')

export const membersOf = (group: ServerGroup, servers: Server[]) => servers.filter((s) => group.serverIds.includes(s.id))

export function countHealth(servers: Server[], status: Record<string, ServerStatus>): Record<HealthKind, number> {
  const counts = { checking: 0, online: 0, warning: 0, offline: 0 }
  for (const s of servers) counts[serverHealth(status[s.id]).kind]++
  return counts
}

export type ShownGroup = {
  group: ServerGroup
  members: Server[]
  // The members the search and the filter leave.
  shown: Server[]
  // Whether anything was left out, or the search is about servers in it.
  narrowed: boolean
}

// A search for a group shows all of it, one for a server only that server.
export function shownGroups(
  groups: ServerGroup[],
  servers: Server[],
  status: Record<string, ServerStatus>,
  query: string,
  filter: StatusFilter,
): ShownGroup[] {
  const q = query.trim().toLowerCase()
  const has = (...texts: string[]) => texts.some((t) => t.toLowerCase().includes(q))
  return groups.flatMap((group) => {
    const members = membersOf(group, servers)
    const named = has(group.name, group.environment, environmentLabel(group.environment))
    const found = named ? members : members.filter((s) => has(s.name, s.host))
    const shown = found.filter((s) => matchesFilter(filter, status[s.id]))
    if (shown.length === 0 && !(named && filter === 'all')) return []
    return [{ group, members, shown, narrowed: filter !== 'all' || !named }]
  })
}
