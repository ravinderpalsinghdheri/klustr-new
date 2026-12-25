import type { ConnectionResult } from '@/lib/api'
import type { ContextHealth } from '@/store/ui.types'

export type ConnectionLabel = { text: string; dotClass: string; textClass: string }

const LABELS: Record<string, ConnectionLabel> = {
  connected: {
    text: 'Connected',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-600 dark:text-emerald-400',
  },
  disconnected: {
    text: 'Disconnected',
    dotClass: 'bg-muted-foreground/50',
    textClass: 'text-muted-foreground',
  },
  failed: {
    text: 'Connection failed',
    dotClass: 'bg-destructive',
    textClass: 'text-destructive',
  },
}

export function connectionLabel(result: ConnectionResult): ConnectionLabel {
  return LABELS[result.status] ?? LABELS.failed
}

// For a TCP-only test, which says nothing about credentials.
export function reachabilityLabel(result: ConnectionResult): ConnectionLabel {
  return result.status === 'connected'
    ? LABELS.connected
    : { ...LABELS.failed, text: 'Not Connected' }
}

// A cluster counts as connected only while the app is using it and its server
// still answers. That an unused one could be reached is not a connection.
export function usageLabel(active: boolean, health?: ContextHealth): ConnectionLabel {
  return active && health?.status !== 'error'
    ? LABELS.connected
    : { ...LABELS.failed, text: 'Disconnected' }
}
