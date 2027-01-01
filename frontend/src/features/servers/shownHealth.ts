import type { ServerStatus } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { serverHealth, type Health } from './health'

// The health to show, where nothing may be on its way: without auto refresh a
// server stays unchecked until the user asks.
export function useShownHealth(status: ServerStatus | undefined): Health {
  const auto = useUIStore((s) => s.serverAutoRefresh)
  return !status && !auto ? { kind: 'checking', label: 'Not checked', detail: 'Auto refresh is off' } : serverHealth(status)
}
