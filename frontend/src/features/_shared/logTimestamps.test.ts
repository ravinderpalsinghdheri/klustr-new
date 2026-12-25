import { describe, expect, it } from 'vitest'
import { formatLogTimestamp, lineInZone } from './logTimestamps'
import type { LogLine } from './logView'

describe('formatLogTimestamp', () => {
  it.each([
    ['2026-05-16T17:50:33.123Z hello', '2026-05-16T23:20:33.123+05:30 hello'],
    ['2026-12-31T18:30:00.000Z new year', '2027-01-01T00:00:00.000+05:30 new year'],
    ['2028-02-28T20:00:00.500Z leap day', '2028-02-29T01:30:00.500+05:30 leap day'],
  ])('converts %s to IST', (utc, ist) => {
    expect(formatLogTimestamp(utc, 'IST')).toBe(ist)
    expect(formatLogTimestamp(utc, 'UTC')).toBe(utc)
    expect(formatLogTimestamp(utc, null)).toBe(utc.slice(25))
  })

  it('leaves timestamps inside the message and lines without one alone', () => {
    expect(formatLogTimestamp('2026-05-16T17:50:33.123Z at 2026-05-16T17:50:33.100Z done', 'IST')).toBe(
      '2026-05-16T23:20:33.123+05:30 at 2026-05-16T17:50:33.100Z done',
    )
    for (const zone of ['UTC', 'IST', null] as const) {
      expect(formatLogTimestamp('unable to retrieve container logs', zone)).toBe('unable to retrieve container logs')
    }
    expect(formatLogTimestamp('2026-05-16T17:50:33.123Z   at main.go', null)).toBe('  at main.go')
  })
})

describe('lineInZone', () => {
  const source = '2026-05-16T17:50:33.123Z hello'
  const utc: LogLine = { text: `api-0/app | ${source}`, body: source, prefix: 'P', prefixWidth: 12, source, styled: 'old', width: 1 }

  it('keeps the pod label, drops cached rendering and round-trips', () => {
    const ist = lineInZone(utc, 'IST')
    expect(ist).toEqual({
      text: 'api-0/app | 2026-05-16T23:20:33.123+05:30 hello',
      body: '2026-05-16T23:20:33.123+05:30 hello',
      prefix: 'P',
      prefixWidth: 12,
      source,
    })
    expect(lineInZone(ist, 'IST')).toBe(ist)
    expect(lineInZone(ist, 'UTC')).toMatchObject({ text: utc.text, body: source })
    const hidden = lineInZone(ist, null)
    expect(hidden).toMatchObject({ text: 'api-0/app | hello', body: 'hello' })
    expect(lineInZone(hidden, 'IST')).toEqual(ist)
  })

  it('never touches a line streamed without timestamps', () => {
    const plain: LogLine = { text: source, body: source, prefix: '', prefixWidth: 0 }
    expect(lineInZone(plain, 'IST')).toBe(plain)
  })
})
