import { HEALTH_DOT, HEALTH_TEXT } from '@/features/servers/health'
import { linkStatus } from '@/features/servers/files/linkFailure'
import type { FileLink } from '@/store/serverFiles'

// Grey until this window has tried to connect once.
export function centerStatus(link: FileLink | undefined, connecting: boolean): { text: string; dot: string; tone: string } {
  if (!link && !connecting) return { text: 'Not connected', dot: 'bg-muted-foreground/40', tone: HEALTH_TEXT.checking }
  const { kind, text } = linkStatus(link, connecting)
  return { text, dot: HEALTH_DOT[kind], tone: HEALTH_TEXT[kind] }
}
