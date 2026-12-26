import type { ShellInfo } from './api'

type Tone = 'good' | 'busy' | 'bad'

const DOT: Record<Tone, string> = {
  good: 'bg-emerald-500',
  busy: 'bg-amber-500 animate-pulse',
  bad: 'bg-red-500',
}
const TEXT: Record<Tone, string> = {
  good: 'text-emerald-600 dark:text-emerald-400',
  busy: 'text-amber-600 dark:text-amber-400',
  bad: 'text-red-600 dark:text-red-400',
}

export function describe(info: ShellInfo): { label: string; dot: string; text: string } {
  const [label, tone] = labelOf(info)
  return { label, dot: DOT[tone], text: TEXT[tone] }
}

function labelOf(info: ShellInfo): [string, Tone] {
  switch (info.state as string) {
    case 'connected':
      return ['Connected', 'good']
    case 'checking':
      return ['Checking', 'good']
    case 'connecting':
      return ['Connecting', 'busy']
    case 'reconnecting':
      return [info.attempt > 0 ? `Reconnecting (${info.attempt} of ${info.maxAttempts})` : 'Reconnecting', 'busy']
    case 'lost':
      return ['Connection Lost', 'bad']
    case 'failed':
      return [info.wasConnected ? 'Reconnection Failed' : 'Connection Failed', 'bad']
    default:
      return ['Disconnected', 'bad']
  }
}

// The line the terminal gets when a session changes from one state to another.
export function noteFor(before: ShellInfo | null, info: ShellInfo): string | null {
  const dim = (text: string) => `\x1b[2m# ${text}\x1b[0m`
  const red = (text: string) => `\x1b[31m# ${text}\x1b[0m`
  const same = before?.state === info.state
  switch (info.state as string) {
    case 'connecting':
      return same ? null : dim(`connecting to ${info.user}@${info.host}:${info.port}`)
    case 'reconnecting':
      // With a time set it is still waiting for that.
      if (info.nextAttemptAt || (same && !before?.nextAttemptAt)) return null
      return dim(info.attempt > 0 ? `reconnecting, attempt ${info.attempt} of ${info.maxAttempts}` : 'reconnecting')
    case 'lost':
      return same ? null : red(`connection lost: ${info.problem}`)
    case 'failed':
      return same ? null : red(`not connected: ${info.problem}`)
    case 'disconnected':
      return same || !before ? null : dim('disconnected')
    default:
      return null
  }
}

// What a session needs from the user before it can connect, if anything.
export function needOf(info: ShellInfo): 'secret' | 'hostkey' | null {
  if (info.state !== 'failed') return null
  if (info.needs) return 'secret'
  return info.hostKey.fingerprint ? 'hostkey' : null
}
