import type { SessionState } from '@/store/servers'

export const SESSION_LABEL: Record<SessionState, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  disconnected: 'Disconnected',
}

export const SESSION_DOT: Record<SessionState, string> = {
  connecting: 'bg-amber-500 animate-pulse',
  connected: 'bg-emerald-500',
  disconnected: 'bg-red-500',
}

export const SESSION_TEXT: Record<SessionState, string> = {
  connecting: 'text-amber-600 dark:text-amber-400',
  connected: 'text-emerald-600 dark:text-emerald-400',
  disconnected: 'text-red-600 dark:text-red-400',
}
