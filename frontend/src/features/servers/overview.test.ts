import { expect, it } from 'vitest'
import type { Server, ServerStatus } from '@/store/servers'
import { formatReadTime } from './health'
import { busiest, formatCores, resourceTotals, sameMachines, serverAlerts } from './overview'

const GIB = 1024 ** 3
const own = { device: '', fsType: '', network: false, problem: '' }
const server = (name: string, host = name) => ({ id: name, name, host }) as Server
const status = (over: Partial<ServerStatus> = {}) =>
  ({
    state: 'online', problem: '', cpus: 4, cpuPercent: 50, memPercent: 25, memTotalBytes: 8 * GIB, memUsedBytes: 2 * GIB,
    disks: [{ ...own, mount: '/', totalBytes: 100 * GIB, usedBytes: 40 * GIB, availBytes: 55 * GIB, percent: 43 }],
    lastConnectedAt: '', ...over,
  }) as ServerStatus

it('weighs each server by its size and leaves out those without a live reading', () => {
  const big = status({ cpus: 12, cpuPercent: 10, memTotalBytes: 24 * GIB, memUsedBytes: 22 * GIB, disks: [
    { ...own, mount: '/', totalBytes: 100 * GIB, usedBytes: 90 * GIB, availBytes: 5 * GIB, percent: 95 },
    { ...own, mount: '/data', totalBytes: 200 * GIB, usedBytes: 0, availBytes: 190 * GIB, percent: 0 },
  ] })
  const totals = resourceTotals([status(), big, status({ state: 'offline' }), status({ problem: 'no /proc' }), undefined])
  expect(totals.cpu).toMatchObject({ total: 16, percent: 20 })
  expect([totals.cpu!.used, totals.cpu!.free].map(formatCores)).toEqual(['3.2', '12.8'])
  expect(totals.memory).toEqual({ used: 24 * GIB, free: 8 * GIB, total: 32 * GIB, percent: 75 })
  expect(totals.disk).toEqual({ used: 130 * GIB, free: 250 * GIB, total: 400 * GIB, percent: 34 })
  expect(totals).toMatchObject({ counted: 2, excluded: 2, checking: 1 })
})

it('counts a shared pool once and leaves network storage to its own server', () => {
  const disk = { fsType: 'zfs', network: false, problem: '', totalBytes: 60, usedBytes: 10, availBytes: 50, percent: 17 }
  const totals = resourceTotals([status({ disks: [
    { ...disk, mount: '/tank', device: 'tank' },
    { ...disk, mount: '/tank/home', device: 'tank/home', usedBytes: 30, totalBytes: 80 },
    { ...disk, mount: '/mnt/nas', device: 'nas:/x', fsType: 'nfs4', network: true },
    { ...disk, mount: '/broken', device: '', fsType: '', percent: -1, problem: 'Input/output error', totalBytes: 0, usedBytes: 0, availBytes: 0 },
  ] })])
  expect(totals.disk).toEqual({ used: 40, free: 50, total: 90, percent: 44 })
})

it('leaves out only the metric a server did not report, and has no total without data', () => {
  expect(resourceTotals([status({ cpuPercent: -1 }), status({ cpus: 1 })])).toMatchObject({ cpu: { total: 1 }, memory: { total: 16 * GIB } })
  // A small server's share is not rounded up on the way.
  const { cpu } = resourceTotals([status({ cpus: 1, cpuPercent: 5 })])
  expect([cpu!.percent, formatCores(cpu!.used), formatCores(cpu!.free)]).toEqual([5, '0.05', '0.95'])
  expect(resourceTotals([status({ state: 'offline' })])).toMatchObject({ cpu: null, memory: null, disk: null })
})

it('lists what needs attention, critical first, and nothing else', () => {
  const at = '2026-01-02T03:04:05Z'
  const row = (name: string, over: Partial<ServerStatus>) => ({ server: server(name), status: status(over) })
  const alerts = serverAlerts([
    row('fine', {}),
    row('full', { memPercent: 96, cpuPercent: 99, load5: 8, disks: [
      { ...own, mount: '/', totalBytes: 1, usedBytes: 1, availBytes: 0, percent: 88 },
      { ...own, mount: '/data', totalBytes: 1, usedBytes: 1, availBytes: 0, percent: 85 },
    ] }),
    row('down', { state: 'offline', problem: 'timeout' }),
    row('down-from-start', { state: 'offline', lastConnectedAt: at }),
    row('never', { state: 'offline' }),
    row('locked', { state: 'auth', problem: 'Enter the password' }),
    row('replaced', { state: 'hostkey-changed', problem: 'Another key' }),
    row('left', { state: 'disconnected' }),
    { server: server('new'), status: undefined },
  ], { offlineSince: { down: at, 'down-from-start': '' }, failures: { down: 4, never: 2 }, lastRead: {}, updates: {} })
  expect(alerts.map((a) => [a.severity, a.servers[0].name, a.title, a.message, a.actionLabel])).toEqual([
    ['critical', 'down', 'Server Unreachable', `Not reachable since ${formatReadTime(at)}, 4 checks failed in a row`, 'Check connection'],
    ['critical', 'down-from-start', 'Server Unreachable', `Not reachable. Last connected ${formatReadTime(at)}`, 'Check connection'],
    ['critical', 'full', 'High RAM Usage', 'Memory is 96% used, 6.0 GiB available', 'Details'],
    ['critical', 'never', 'Server Unreachable', 'Not reachable', 'Check connection'],
    ['critical', 'replaced', 'Host Key Changed', 'Another key', 'Review key'],
    ['warning', 'full', 'High Disk Usage', 'Disk is 88% full, 0 B available', 'Details'],
    ['warning', 'full', 'High Disk Usage', 'Disk /data is 85% full, 0 B available', 'Details'],
    ['warning', 'full', 'High CPU Usage', 'CPU is at 99%', 'Details'],
    ['warning', 'full', 'High Load Average', 'Load is 8.0 over 5 minutes, on 4 cores', 'Details'],
    ['warning', 'locked', 'Sign-in Failed', 'Reachable, not signed in. Enter the password', 'Sign in'],
  ])
  expect(new Set(alerts.map((a) => a.id)).size).toBe(alerts.length)
})

const NOTHING = { offlineSince: {}, failures: {}, lastRead: {}, updates: {} }

it('counts a machine that is listed twice once, and says so once', () => {
  const rows = [
    { server: server('a', '10.0.0.1'), status: status({ machineId: 'm1' }) },
    { server: server('b', '10.0.0.1'), status: status({ machineId: 'm1' }) },
    { server: server('c', '10.0.0.1'), status: status({ machineId: 'm2' }) },
    { server: server('d', 'web.example'), status: status({ machineId: 'm3' }) },
    { server: server('e', '10.0.0.5'), status: status({ machineId: 'm3' }) },
    { server: server('f', '10.0.0.6'), status: undefined },
    { server: server('g', '10.0.0.6'), status: status({ state: 'offline' }) },
    { server: server('h', '10.0.0.8'), status: status() },
  ]
  expect(resourceTotals(rows.map((r) => r.status))).toMatchObject({ counted: 6, repeated: 2, cpu: { total: 16 } })
  expect(sameMachines(rows).map((set) => set.map((r) => r.server.name))).toEqual([['a', 'b'], ['d', 'e'], ['f', 'g']])
  const same = serverAlerts(rows, NOTHING).filter((a) => a.action === 'compare')
  expect(same.map((a) => [a.severity, a.title, a.message])).toEqual([
    ['info', 'Duplicate Server Address', 'a and b use 10.0.0.1'],
    ['info', 'Same Machine Twice', 'd and e are one machine at web.example and 10.0.0.5'],
    ['info', 'Duplicate Server Address', 'f and g use 10.0.0.6'],
  ])
  // One that was not read yet goes by its address.
  expect(sameMachines([rows[0], { ...rows[1], status: undefined }])).toHaveLength(1)
})

it('puts all waiting updates into one alert, and names the busiest servers', () => {
  const rows = ['a', 'b', 'c'].map((name, i) => ({ server: server(name, `10.0.0.${i}`), status: status({ cpuPercent: 10 * i, memPercent: 5 }) }))
  const waiting = (...security: boolean[]) => ({ data: { packages: security.map((s) => ({ security: s })) }, error: null, checking: false }) as never
  const updates = { a: waiting(false, true), b: waiting(false), c: waiting() }
  expect(serverAlerts(rows, { ...NOTHING, updates }).map((a) => [a.severity, a.message, a.actionLabel])).toEqual([
    ['info', '3 updates are waiting across 2 servers, 1 for security', 'Review Updates'],
  ])
  expect(busiest(rows, 'cpu')).toMatchObject({ server: { name: 'c' }, percent: 20 })
  expect(busiest([{ server: server('x'), status: undefined }], 'cpu')).toBeNull()
  expect(serverAlerts(rows, NOTHING)).toEqual([])
})
