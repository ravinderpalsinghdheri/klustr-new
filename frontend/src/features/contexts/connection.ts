import type { ConnectionResult, ContextInfo } from '@/lib/api'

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

// What a card shows while there is no result. Contexts with a credential
// command are never tested unasked: see versionProbeTargets.
export function untestedLabel(context: ContextInfo): ConnectionLabel {
  return {
    text: context.execCommand ? 'Not tested' : 'Checking…',
    dotClass: 'bg-muted-foreground/30',
    textClass: 'text-muted-foreground',
  }
}
