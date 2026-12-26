import { describe, expect, it } from 'vitest'
import { model } from '@/test/model'
import type { Server, ServerStatus, UpdatesState } from '@/store/servers'
import { formatBytes, formatUptime, matchesFilter, matchesQuery, percentLabel, serverForNode, serverHealth } from './health'

const online = (over: Partial<ServerStatus> = {}) =>
  model<ServerStatus>({ state: 'online', problem: '', cpuPercent: 10, memPercent: 20, disks: [], failed: [], ...over })
const disk = (mount: string, percent: number) => ({ mount, percent, totalBytes: 1, usedBytes: 1, availBytes: 0 })
const server = (over: Partial<Server>) =>
  model<Server>({ id: 'x', name: 'x', host: '', role: '', group: '', tags: [], ...over })

describe('serverHealth', () => {
  it('warns from the fullest disk, memory and CPU', () => {
    expect(serverHealth(online()).kind).toBe('online')
    expect(serverHealth(online({ disks: [disk('/', 40), disk('/srv', 88)] }))).toEqual({
      kind: 'warning',
      label: 'Warning',
      detail: 'Disk /srv is 88% full',
    })
    expect(serverHealth(online({ disks: [disk('/', 85)], memPercent: 95 })).detail).toBe('Disk is 85% full · Memory is 95% used')
  })
  it('is online only when signed in', () => {
    expect(serverHealth(undefined).kind).toBe('checking')
    expect(serverHealth(online({ state: 'offline', problem: 'refused' }))).toMatchObject({ kind: 'offline', detail: 'refused' })
    expect(serverHealth(online({ state: 'disconnected' })).kind).toBe('offline')
    expect(serverHealth(online({ state: 'auth', problem: 'refused' }))).toMatchObject({
      kind: 'offline',
      detail: 'Reachable, not signed in. refused',
    })
    for (const state of ['hostkey', 'hostkey-changed']) {
      expect(serverHealth(online({ state })).kind).toBe('warning')
    }
    expect(serverHealth(online({ problem: 'no /proc' })).kind).toBe('warning')
  })
})

it('filters by state, updates and text', () => {
  const updates = model<UpdatesState>({ data: { manager: 'apt', packages: [{ name: 'a' }] } })
  expect(matchesFilter('updates', online(), updates)).toBe(true)
  expect(matchesFilter('updates', online(), undefined)).toBe(false)
  expect(matchesFilter('online', undefined, undefined)).toBe(false)
  const db = server({ name: 'db-01', host: '10.0.2.10', tags: ['Prod'] })
  for (const q of ['', ' DB ', '10.0.2', 'prod']) expect(matchesQuery(db, q)).toBe(true)
  expect(matchesQuery(db, 'web')).toBe(false)
})

it('finds the server behind a node by its address or name', () => {
  const servers = [server({ id: 'a', host: '10.0.0.5' }), server({ id: 'b', host: 'n2' })]
  expect(serverForNode(servers, 'n1', '10.0.0.5')?.id).toBe('a')
  expect(serverForNode(servers, 'n2', '10.0.0.6')?.id).toBe('b')
  expect(serverForNode(servers, 'n3', '9.9.9.9')).toBeUndefined()
})

it('formats readings', () => {
  expect([0, 90, 3_600, 41 * 86_400].map(formatUptime)).toEqual(['—', '1 minute', '1 hour', '41 days'])
  expect([512, 1536, 20 * 1024 ** 3].map(formatBytes)).toEqual(['512 B', '1.5 KiB', '20 GiB'])
  expect([undefined, -1, 0].map(percentLabel)).toEqual(['–', '–', '0%'])
})
