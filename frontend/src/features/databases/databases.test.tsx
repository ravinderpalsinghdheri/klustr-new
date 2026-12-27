import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDatabasesStore } from '@/store/databases'
import { dbApi, type Alert, type Cluster, type ClusterNode, type Instance, type Series, type Status } from './api'
import { niceMax, segments } from './chart'
import { DatabasesApp } from './DatabasesApp'
import { addressOf, alertMessage, average, formatMetric, metricText, onePerMachine, toCSV } from './format'
import { monitoringAccount } from './monitoringAccount'
import { readUri } from './mongoUri'
import { missing } from './steps'
import { sortRows } from './table'
import { layout } from './topologyLayout'
import { bounds, linesFor } from './useHistory'

vi.mock('@/lib/runtime', () => ({ EventsOn: () => () => {}, ClipboardSetText: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { version: () => Promise.resolve('1'), listContexts: () => Promise.resolve({ contexts: [{ name: 'prod' }] }), listServers: () => Promise.resolve([]) } }))
vi.mock('./api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { dbApi: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn()) }) }
})
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const instance = (id: string, over: Partial<Instance> = {}) =>
  ({
    id, name: id, engine: 'postgresql', uri: '', timeoutSeconds: 0, host: '10.0.0.1', port: 5432, user: 'mon', database: '', tls: 'off', environment: '', tags: [], cluster: '',
    route: 'direct', serverId: '', kubeContext: '', kubeNamespace: '', kubeService: '', hostSource: 'none', prometheusUrl: '', prometheusInstance: '',
    intervalSeconds: 15, paused: false, logPath: '', backupSource: 'none', backupPath: '', backupMaxAgeHours: 26, ...over,
  }) as Instance
const status = (id: string, metrics: Record<string, number>, over: Partial<Status> = {}) =>
  ({
    id, state: 'online', health: 'healthy', problem: '', needsSecret: false, secretIn: '', version: '17', dataDir: '', metrics, notes: {}, filesystems: [], hostProblem: '',
    replication: { kind: '', role: 'standalone', key: '', self: [], upstream: '', mode: '', problem: '', peers: [], operated: '', phase: '' },
    backup: { state: '', source: '', destination: '', problem: '', retention: '', checkedAt: '', files: [] }, lastSuccessAt: '', lastAttemptAt: '', nextAttemptAt: '', ...over,
  }) as Status
const node = (id: string, role: string, upstream = '') => ({ id, name: id, role, upstream }) as ClusterNode

describe('figures', () => {
  it('shows what was not measured as N/A, never as zero', () => {
    expect(metricText(undefined, 'cpu_pct')).toBe('N/A')
    expect(metricText(status('a', { cpu_pct: 0 }), 'cpu_pct')).toBe('0%')
    expect(average([status('a', { cpu_pct: 10 }), status('b', {}), undefined], 'cpu_pct')).toBe(10)
    expect(average([status('b', {})], 'cpu_pct')).toBeNull()
  })
  it('counts a machine with several databases once', () => {
    const list = [instance('a', { hostSource: 'local' }), instance('b', { hostSource: 'local' }), instance('c', { hostSource: 'server', serverId: '1' }), instance('d'), instance('e')]
    expect(onePerMachine(list).map((i) => i.id)).toEqual(['a', 'c', 'd', 'e'])
  })
  it('puts alerts into words', () => {
    expect(alertMessage({ name: 'High disk consumption', subject: '/data', metric: 'disk_pct', value: 91.2, threshold: 90 } as Alert)).toBe('High disk consumption on /data: 91.2%, limit 90%')
    expect(alertMessage({ name: 'Database offline', subject: '', metric: 'offline', problem: 'refused', value: 1, threshold: 1 } as Alert)).toBe('Database offline: refused')
  })
  it('keeps formulas out of a CSV file', () => {
    expect(toCSV([['=1+1', 'a,"b"', -5, null]])).toBe(`'=1+1,"a,""b""",-5,\n`)
  })
  it('formats units', () => {
    expect(formatMetric('replication_lag_s', 180)).toBe('3 min')
    expect(formatMetric('latency_ms', 0.05)).toBe('0.05 ms')
  })
})

describe('charts', () => {
  const series = (id: string, values: (number | null)[], metric = 'qps') => ({ instanceId: id, metric, points: values.map((value, i) => ({ time: i * 60, value })) }) as Series
  it('leaves gaps open', () => {
    const points = [1, 2, null, 3].map((value, time) => ({ time, value }))
    expect(segments(points, (t) => t, (v) => v)).toEqual(['M0.0,1.0L1.0,2.0', 'M3.0,3.0L3.0,3.0'])
  })
  it('sums, averages or takes the largest for a cluster', () => {
    const cluster = { id: 'c', label: 'c', members: ['a', 'b'] }
    const value = (metric: string) => linesFor([cluster], metric, [series('a', [10], metric), series('b', [30], metric)])[0].points[0].value
    expect([value('qps'), value('cpu_pct'), value('replication_lag_s')]).toEqual([40, 20, 30])
  })
  it('ends the axis on a round figure', () => {
    expect([niceMax(3, 'percent'), niceMax(66, 'percent'), niceMax(31, 'rate'), niceMax(0, 'rate')]).toEqual([5, 100, 40, 1])
  })
  it('reads periods', () => {
    expect(bounds({ id: '1h', from: '', to: '' }, 7_200_000)).toEqual([3600, 7200])
  })
})

it('puts replicas under what feeds them', () => {
  const { placed } = layout([node('r1', 'replica', 'p'), node('p', 'primary'), node('s', 'sentinel'), node('r2', 'replica', 'r1')], 800)
  const y = Object.fromEntries(placed.map((p) => [p.node.id, p.y]))
  expect(y.s).toBeLessThan(y.p)
  expect(y.p).toBeLessThan(y.r1)
  expect(y.r1).toBeLessThan(y.r2)
  // Two that feed each other must not hang it.
  expect(layout([node('a', 'primary', 'b'), node('b', 'primary', 'a')], 800).placed).toHaveLength(2)
})

it('sorts by value and keeps the given order without one', () => {
  const columns = [{ id: 'n', header: 'n', cell: () => null, sort: (r: { n: number }) => r.n }]
  const rows = [{ n: 2 }, { n: -Infinity }, { n: 10 }]
  expect(sortRows(rows, columns, { id: 'n', desc: true }).map((r) => r.n)).toEqual([10, 2, -Infinity])
  expect(sortRows(rows, columns, null)).toBe(rows)
})

it('checks every step of the wizard', () => {
  expect(missing(0, instance('a', { host: '' }))).not.toBe('')
  expect(missing(0, instance('a', { route: 'ssh' }))).toContain('SSH server')
  expect(missing(0, instance('a', { route: 'kubernetes', host: '' }))).toContain('Kubernetes')
  expect(missing(1, instance('a', { user: '' }))).not.toBe('')
  expect(missing(1, instance('a', { user: '', engine: 'redis' }))).toBe('')
  expect(missing(2, instance('a', { backupSource: 'folder', backupPath: '/b' }))).not.toBe('')
  expect(missing(2, instance('a'))).toBe('')
})

describe('MongoDB URI', () => {
  it('moves the account out', () => {
    expect(readUri('mongodb://mon:p%40ss@a:27017,b:27018/admin?replicaSet=rs0')).toMatchObject({ kind: 'standard', user: 'mon', password: 'p@ss', rest: 'mongodb://a:27017,b:27018/admin?replicaSet=rs0', hosts: ['a:27017', 'b:27018'], tls: false })
    expect(readUri(' mongodb+srv://mon:p@s%s@c.x.mongodb.net/?w=majority ')).toMatchObject({ kind: 'srv', password: 'p@s%s', rest: 'mongodb+srv://c.x.mongodb.net/?w=majority', atlas: true, tls: true })
    expect(readUri('mongodb+srv://mon:<db_password>@c.x.mongodb.net/?tls=false')).toMatchObject({ user: 'mon', password: '', tls: false })
    expect(readUri('postgres://a')).toBeNull()
  })
  it('does not ask for a host or port beside it', () => {
    const at = (uri: string) => missing(0, instance('a', { engine: 'mongodb', host: '', port: 0, uri }), true)
    expect(at('mongodb+srv://c.x.net/')).toBe('')
    expect(at('mongodb+srv://c.x.net:27017/')).toContain('no port')
    expect(at('c.x.net')).toContain('mongodb://')
  })
  it('shows an SRV address without a port', () => {
    expect(addressOf(instance('a', { host: 'c.x.net', port: 0, uri: 'mongodb+srv://c.x.net/' }))).toBe('c.x.net')
  })
})

it('suggests accounts that cannot write', () => {
  for (const engine of ['postgresql', 'mysql', 'mariadb', 'clickhouse', 'redis', 'mongodb']) {
    expect(monitoringAccount(engine)).not.toMatch(/\b(ALL|SUPER|SUPERUSER|INSERT|UPDATE|DELETE|DROP)\b|\+@all/)
  }
})

describe('workspace', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    localStorage.clear()
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    const calls = dbApi as unknown as Record<string, ReturnType<typeof vi.fn>>
    calls.history.mockResolvedValue([])
    calls.report.mockResolvedValue([])
    calls.section.mockResolvedValue([])
    calls.logs.mockResolvedValue({ source: '', problem: '', lines: [] })
    useDatabasesStore.setState({ view: 'overview', detail: null, loaded: true, problem: '', instances: [], status: {}, clusters: [], alerts: [], rules: [] })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={
          // As the application sets it up.
          new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
          <DatabasesApp />
        </QueryClientProvider>,
      ),
    )
  const fill = () =>
    useDatabasesStore.setState({
      instances: [instance('orders'), instance('cache', { engine: 'redis' })],
      status: { orders: status('orders', { qps: 12, cpu_pct: 40 }), cache: status('cache', {}, { state: 'offline', health: 'offline', problem: 'refused' }) },
      clusters: [{ id: 'orders', name: 'shop', kind: 'Streaming replication', engine: 'postgresql', mode: '', phase: '', health: 'healthy', failover: '', failoverReady: false, problems: [], nodes: [{ ...node('orders', 'primary'), instanceId: 'orders' }], metrics: {} } as unknown as Cluster],
    })

  it('offers to add a database when there is none', async () => {
    await render()
    expect(container.textContent).toContain('No databases yet')
    await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add database')!.click())
    expect(document.body.querySelector('[role=dialog]')?.textContent).toContain('Database engine')
  })
  it('finds databases in a Kubernetes cluster', async () => {
    const calls = dbApi as unknown as Record<string, ReturnType<typeof vi.fn>>
    calls.findServices.mockResolvedValue([{ namespace: 'data', name: 'orders', port: 5432, engine: 'postgresql', ready: 1, operator: '' }])
    await render()
    const button = (name: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(name) || b.getAttribute('aria-label') === name)!
    await act(async () => button('Add database').click())
    await act(async () => button('Kubernetes').click())
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(document.body.textContent).toContain('Choose a cluster')
  })
  it('opens every section and every tab of the details', async () => {
    fill()
    await render()
    expect(container.textContent).toContain('N/A')
    for (const view of ['servers', 'clusters', 'analytics', 'queries', 'replication', 'storage', 'alerts', 'backups', 'reports'] as const) {
      await act(async () => useDatabasesStore.getState().setView(view))
      expect(container.textContent).toMatch(/orders|shop|alert/i)
    }
    for (const tab of ['overview', 'metrics', 'queries', 'connections', 'replication', 'storage', 'logs'] as const) {
      await act(async () => useDatabasesStore.getState().open('orders', tab))
      expect(container.querySelector('h1')?.textContent).toBe('orders')
    }
    expect(document.body.textContent).not.toMatch(/slack|e-?mail|sms|phone/i)
  })
  it('asks for a password that is missing', async () => {
    fill()
    useDatabasesStore.setState({ status: { orders: status('orders', {}, { state: 'auth', needsSecret: true }) } })
    await render()
    await act(async () => useDatabasesStore.getState().open('orders'))
    expect(container.querySelector('input[type=password]')).not.toBeNull()
  })
})
