import { afterEach, describe, expect, it } from 'vitest'
import { model } from '@/test/model'
import type { AuditRow } from '@/lib/api.generated'
import { formatDuration, formatTime, liveSeconds, midnight, rangeBounds, setTimeZone, timeSpan, timeZone } from './format'

const row = (over: Partial<AuditRow>) =>
  model<AuditRow>({
    id: 'a', serverId: 's', serverName: 'web', environment: 'production', host: '10.0.0.3', port: 22, remoteUser: 'me',
    user: 'ravi', sourceIp: '', type: 'terminal', initiatedBy: 'user', startedAt: '2026-12-29T09:15:02.000Z',
    connectedAt: '', endedAt: '', status: 'connecting', endReason: '', seconds: -1, reconnects: 0, bookmarked: false, comments: 0, references: [], ...over,
  })

describe('formatDuration', () => {
  it('shows hours, minutes and seconds, and unknown', () => {
    expect(formatDuration(0)).toBe('0s')
    expect(formatDuration(65)).toBe('1m 05s')
    expect(formatDuration(3725)).toBe('1h 02m 05s')
    expect(formatDuration(-1)).toBe('Unknown')
  })
})

describe('liveSeconds', () => {
  it('counts an open session up to now and leaves the others alone', () => {
    const now = new Date('2026-12-29T09:16:04.000Z').getTime()
    expect(liveSeconds(row({ status: 'connected', connectedAt: '2026-12-29T09:15:04.000Z', seconds: 3 }), now)).toBe(60)
    expect(liveSeconds(row({ status: 'disconnected', connectedAt: '2026-12-29T09:15:04.000Z', seconds: 7 }), now)).toBe(7)
    expect(liveSeconds(row({ status: 'interrupted', seconds: -1 }), now)).toBe(-1)
  })
})

describe('timeSpan', () => {
  it('never invents an end', () => {
    expect(timeSpan(row({ status: 'connected' }))).toMatch(/– now$/)
    expect(timeSpan(row({ status: 'interrupted' }))).toMatch(/– not recorded$/)
    expect(timeSpan(row({ status: 'failed', endedAt: '2026-12-29T09:15:03.000Z' }))).toMatch(/ – /)
  })
})

describe('rangeBounds', () => {
  const now = new Date('2026-12-29T12:00:00.000Z').getTime()
  it('turns a range into filter bounds', () => {
    expect(rangeBounds('all', '', '', now)).toEqual({ from: '', to: '' })
    expect(rangeBounds('24h', '', '', now)).toEqual({ from: '2026-12-28T12:00:00Z', to: '' })
    expect(rangeBounds('7d', '', '', now).from).toBe('2026-12-22T12:00:00Z')
  })
  it('takes whole local days for a custom range, the last one included', () => {
    const { from, to } = rangeBounds('custom', '2026-12-01', '2026-12-02', now)
    expect(new Date(to).getTime() - new Date(from).getTime()).toBe(2 * 86_400_000)
    expect(rangeBounds('custom', 'nope', '', now)).toEqual({ from: '', to: '' })
  })
})

describe('time zones', () => {
  afterEach(() => setTimeZone(''))
  it('shows times in the chosen zone and reads custom dates in it', () => {
    setTimeZone('UTC')
    expect(timeZone()).toBe('UTC')
    expect(formatTime('2026-12-29T09:15:02.000Z')).toMatch(/09:15:02\sAM/)
    setTimeZone('Asia/Kolkata')
    expect(formatTime('2026-12-29T09:15:02.000Z')).toMatch(/02:45:02\sPM/)
    expect(new Date(midnight(2026, 12, 29)).toISOString()).toBe('2026-12-28T18:30:00.000Z')
    expect(rangeBounds('custom', '2026-12-29', '2026-12-29')).toEqual({ from: '2026-12-28T18:30:00Z', to: '2026-12-29T18:30:00Z' })
    // Across a daylight-saving change the day still starts at local midnight.
    setTimeZone('America/New_York')
    expect(new Date(midnight(2026, 3, 9)).toISOString()).toBe('2026-03-09T04:00:00.000Z')
  })
  it('ignores a zone it does not know', () => {
    setTimeZone('Mars/Olympus')
    expect(timeZone()).toBe('')
  })
})
