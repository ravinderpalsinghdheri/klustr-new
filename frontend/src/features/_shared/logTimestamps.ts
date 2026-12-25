import type { LogLine } from './logView'

export type LogTimeZone = 'UTC' | 'IST'

export const LOG_TIME_ZONES: ReadonlyArray<{ value: LogTimeZone; label: string }> = [
  { value: 'UTC', label: 'UTC' },
  { value: 'IST', label: 'IST' },
]

// India has no daylight saving time, so a fixed offset is exact.
const IST_OFFSET_MS = 330 * 60_000

// The layout internal/kube/logs.go puts in front of a line. A line the kubelet
// sent without a timestamp does not match and is shown as it is.
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?= )/

export function formatLogTimestamp(source: string, zone: LogTimeZone): string {
  if (zone === 'UTC') return source
  return source.replace(STAMP, (stamp) =>
    new Date(Date.parse(stamp) + IST_OFFSET_MS).toISOString().replace('Z', '+05:30'),
  )
}

// lineInZone rebuilds a line from the text the backend sent, so switching back
// and forth never converts an already converted timestamp. Lines streamed
// without timestamps have no source and are left alone.
export function lineInZone(line: LogLine, zone: LogTimeZone): LogLine {
  if (line.source === undefined) return line
  const body = formatLogTimestamp(line.source, zone)
  if (body === line.body) return line
  const label = line.text.slice(0, line.text.length - line.body.length)
  return { text: label + body, body, prefix: line.prefix, prefixWidth: line.prefixWidth, source: line.source }
}
