import { expect, it } from 'vitest'
import type { Server, ServerStatus } from '@/store/servers'
import { formatReadTime } from './health'
import { formatCores, resourceTotals, serverAlerts } from './overview'

const GIB = 1024 ** 3
const own = { device: '', fsType: '', network: false, problem: '' }
const server = (name: string) => ({ id: name, name }) as Server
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
    row('full', { memPercent: 93, cpuPercent: 99, disks: [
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
  ], { down: at, 'down-from-start': '' })
  expect(alerts.map((a) => [a.severity, a.server.name, a.message, a.actionLabel])).toEqual([
    ['critical', 'down', `Not reachable since ${formatReadTime(at)}`, 'Check connection'],
    ['critical', 'down-from-start', `Not reachable. Last connected ${formatReadTime(at)}`, 'Check connection'],
    ['critical', 'never', 'Not reachable', 'Check connection'],
    ['critical', 'replaced', 'Another key', 'Review key'],
    ['warning', 'full', 'Disk is 88% full', 'Free up space'],
    ['warning', 'full', 'Disk /data is 85% full', 'Free up space'],
    ['warning', 'full', 'Memory is 93% used', 'View details'],
    ['warning', 'full', 'CPU is at 99%', 'View details'],
    ['warning', 'locked', 'Reachable, not signed in. Enter the password', 'Sign in'],
  ])
  expect(new Set(alerts.map((a) => a.id)).size).toBe(alerts.length)
})
