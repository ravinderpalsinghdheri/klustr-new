import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { serverHealth } from './health'
import { HIDDEN_INTERVAL_MS, OFFLINE_INTERVAL_MS, useServerMonitor } from './useServerMonitor'

const listeners = vi.hoisted(() => new Map<string, (id: string) => void>())
vi.mock('@/lib/runtime', () => ({
  EventsOn: (name: string, cb: (id: string) => void) => {
    listeners.set(name, cb)
    return () => listeners.delete(name)
  },
}))
vi.mock('@/lib/api', () => ({
  api: {
    listServers: vi.fn(), listServerGroups: vi.fn().mockResolvedValue([]), checkServer: vi.fn(), expireServerReadings: vi.fn(), checkServerUpdates: vi.fn().mockResolvedValue({ packages: [] }),
  },
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const states: Record<string, string> = {}
const check = vi.mocked(api.checkServer)
const kind = (id: string) => serverHealth(useServersStore.getState().status[id]).kind
let root: ReturnType<typeof createRoot>
function Monitor() {
  useServerMonitor()
  return null
}

beforeEach(() => {
  vi.useFakeTimers()
  root = createRoot(document.createElement('div'))
  useServersStore.setState({ servers: [], status: {}, lastRead: {}, failures: {} })
  useUIStore.setState({ serverAutoRefresh: true, serverRefreshSeconds: 15 })
  vi.mocked(api.listServers).mockResolvedValue([model<Server>({ id: 'a' }), model<Server>({ id: 'b' })])
  check.mockReset().mockImplementation(async (id: string) =>
    model<ServerStatus>({ state: states[id], problem: '', checkedAt: new Date().toISOString(), disks: [], cpuPercent: 1, memPercent: 1 }),
  )
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

it('checks every server from the start, on a timer and when a connection changes', async () => {
  Object.assign(states, { a: 'online', b: 'auth' })
  useUIStore.setState({ workspace: 'cluster' })
  await act(async () => root.render(<Monitor />))
  expect([kind('a'), kind('b')]).toEqual(['online', 'warning'])

  states.a = 'disconnected'
  await act(async () => listeners.get('servers:connection')!('a'))
  expect(kind('a')).toBe('offline')
  expect(check).toHaveBeenCalledTimes(3)

  Object.assign(states, { a: 'online', b: 'online' })
  await act(() => vi.advanceTimersByTimeAsync(HIDDEN_INTERVAL_MS))
  expect([kind('a'), kind('b')]).toEqual(['online', 'online'])

  await act(async () => useUIStore.setState({ workspace: 'servers' }))
  states.b = 'offline'
  await act(() => vi.advanceTimersByTimeAsync(OFFLINE_INTERVAL_MS))
  expect([kind('a'), kind('b')]).toEqual(['online', 'offline'])
})

it('reads metrics at the chosen interval and applies a new one at once', async () => {
  Object.assign(states, { a: 'online', b: 'online' })
  useUIStore.setState({ workspace: 'servers', serverRefreshSeconds: 600 })
  await act(async () => root.render(<Monitor />))
  const calls = () => check.mock.calls.filter(([id]) => id === 'a').length
  expect(calls()).toBe(1)
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(calls()).toBe(1)
  await act(async () => useUIStore.getState().setServerRefreshSeconds(30))
  expect(calls()).toBe(2)
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(calls()).toBe(6)
  // Back to a longer one: nothing is due until it has passed.
  await act(async () => useUIStore.getState().setServerRefreshSeconds(60))
  await act(() => vi.advanceTimersByTimeAsync(59_000))
  expect(calls()).toBe(6)
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect(calls()).toBe(7)
})

it('checks nothing while auto refresh is off, except when asked, and goes on once it is on', async () => {
  Object.assign(states, { a: 'online', b: 'offline' })
  useUIStore.setState({ workspace: 'servers', serverAutoRefresh: false })
  await act(async () => root.render(<Monitor />))
  await act(() => vi.advanceTimersByTimeAsync(3_600_000))
  await act(async () => useUIStore.setState({ workspace: 'cluster' }))
  await act(async () => useUIStore.setState({ workspace: 'servers' }))
  expect(check).not.toHaveBeenCalled()
  await act(async () => useServersStore.getState().checkAll())
  expect([kind('a'), kind('b')]).toEqual(['online', 'offline'])
  expect(api.expireServerReadings).toHaveBeenCalledOnce()
  // Neither the refresh nor another interval turns it on.
  await act(async () => useUIStore.getState().setServerRefreshSeconds(5))
  await act(() => vi.advanceTimersByTimeAsync(600_000))
  expect(check).toHaveBeenCalledTimes(2)
  await act(async () => useUIStore.getState().setServerAutoRefresh(true))
  expect(check.mock.calls.length).toBeGreaterThan(2)
})

it('never asks a server twice at once, and keeps the time of the last good reading', async () => {
  Object.assign(states, { a: 'online', b: 'online' })
  useUIStore.setState({ workspace: 'servers', serverRefreshSeconds: 10 })
  await act(async () => root.render(<Monitor />))
  const good = useServersStore.getState().lastRead.a
  expect(good).toBeTruthy()
  let answer!: (s: ServerStatus) => void
  check.mockClear().mockImplementation((id) =>
    id === 'a' ? new Promise((resolve) => { answer = resolve }) : Promise.reject(new Error('gone')),
  )
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(check.mock.calls.filter(([id]) => id === 'a')).toHaveLength(1)
  await act(async () => answer(model<ServerStatus>({ state: 'offline', problem: 'lost', checkedAt: 'later', disks: [] })))
  expect(kind('a')).toBe('offline')
  expect(useServersStore.getState().lastRead.a).toBe(good)
})

it('asks a server that stays away less and less often, until the user refreshes', async () => {
  Object.assign(states, { a: 'online', b: 'offline' })
  useUIStore.setState({ workspace: 'servers' })
  await act(async () => root.render(<Monitor />))
  const calls = () => check.mock.calls.filter(([id]) => id === 'b').length
  const after = async (ms: number) => {
    await act(() => vi.advanceTimersByTimeAsync(ms))
    return calls()
  }
  // After 15 s, then 30 s, 1 min, 2 min, 4 min and never more than 5 min.
  expect([await after(16_000), await after(31_000), await after(61_000), await after(121_000), await after(241_000)]).toEqual([2, 3, 4, 5, 6])
  expect([await after(301_000), await after(301_000)]).toEqual([7, 8])
  expect(useServersStore.getState().failures).toEqual({ b: 8 })
  await act(async () => useServersStore.getState().checkAll())
  expect([calls(), await after(16_000)]).toEqual([9, 10])
  states.b = 'online'
  await after(31_000)
  expect(useServersStore.getState().failures).toEqual({})
})

it('keeps the last good figures of a server that gives no newer ones', async () => {
  Object.assign(states, { a: 'online', b: 'online' })
  useUIStore.setState({ workspace: 'servers' })
  await act(async () => root.render(<Monitor />))
  const good = useServersStore.getState().status.a
  states.a = 'offline'
  await act(() => vi.advanceTimersByTimeAsync(16_000))
  expect(useServersStore.getState().status.a.state).toBe('offline')
  expect(useServersStore.getState().lastGood.a).toBe(good)
})
