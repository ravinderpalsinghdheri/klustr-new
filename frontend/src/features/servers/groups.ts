import type { Server, ServerGroup, ServerStatus } from '@/store/servers'
import { serverHealth, type HealthKind } from './health'

export const UNGROUPED = 'Ungrouped'

export const EXAMPLE_GROUPS = [
  'Production', 'Development', 'Staging', 'Database Servers', 'Web Servers', 'Kubernetes Nodes', 'CI/CD', 'Backup Servers',
]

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
