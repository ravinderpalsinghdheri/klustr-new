import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { AllServersView } from './AllServersView'
import { PowerDialog } from './PowerDialog'
import { WorkspaceSwitch } from './WorkspaceSwitch'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return {
    api: new Proxy(calls, {
      get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])),
    }),
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const ui = useUIStore.getState()
const initial = useServersStore.getState()
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>

const server = (id: string, over: Partial<Server> = {}) =>
  model<Server>({
    id, name: id, host: `10.0.0.${id.length}`, port: 22, user: 'me', auth: 'agent', keyPath: '',
    group: '', role: '', tags: [], nodeContext: '', nodeName: '', ...over,
  })
const reading = (over: Partial<ServerStatus> = {}) =>
  model<ServerStatus>({
    state: 'online', problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, platform: 'linux', os: 'Ubuntu',
    kernel: '', uptimeSeconds: 86_400, cpus: 2, cpuPercent: 5, memPercent: 5, memTotalBytes: 1, memUsedBytes: 1,
    disks: [{ mount: '/', percent: 88, totalBytes: 1, usedBytes: 1 }], failed: [], services: [], ...over,
  })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useUIStore.setState(ui, true)
  useServersStore.setState(initial, true)
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = (node: ReactNode) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>{node}</TooltipProvider>
      </QueryClientProvider>,
    ),
  )
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  )!
const click = (el: HTMLElement) => act(async () => el.click())
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('switches the workspace, marks it and remembers it', async () => {
  await render(<WorkspaceSwitch />)
  expect(button('Cluster').getAttribute('aria-pressed')).toBe('true')
  await click(button('Servers'))
  expect(button('Servers').getAttribute('aria-pressed')).toBe('true')
  expect(useUIStore.getState().workspace).toBe('servers')
  expect(localStorage.getItem('klustr-workspace')).toBe('servers')
})

it('lists servers and opens one with its warning', async () => {
  useServersStore.setState({
    loaded: true,
    servers: [server('web'), server('backup')],
    status: { web: reading(), backup: reading({ state: 'offline', problem: 'no route', disks: [] }) },
  })
  await render(<AllServersView />)
  expect(button('Warning 1')).toBeTruthy()
  await click(button('Offline 1'))
  expect([...document.querySelectorAll('tbody tr')].map((r) => r.textContent)).toEqual([expect.stringContaining('backup')])
  await click(button('All 2'))
  await click(document.querySelector<HTMLElement>('tbody tr')!)
  expect(document.querySelector('aside')?.textContent).toContain('Disk is 88% full')
  expect(button('Reboot').disabled).toBe(false)
  await act(async () => useUIStore.getState().setGlobalReadOnly(true))
  for (const label of ['Open SSH', 'Reboot', 'Shut down']) expect(button(label).disabled).toBe(true)
  expect(button('View logs').disabled).toBe(false)
})

it('trusts exactly the host key it shows', async () => {
  useServersStore.setState({
    loaded: true,
    selectedId: 'web',
    servers: [server('web')],
    status: { web: reading({ state: 'hostkey', hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:abc' } }) },
  })
  mocked.checkServer.mockResolvedValue(reading())
  mocked.checkServerUpdates.mockResolvedValue({ manager: 'apt', packages: [], rebootRequired: false, checkedAt: '', note: '' })
  await render(<AllServersView />)
  expect(document.body.textContent).toContain('SHA256:abc')
  await click(button('Trust and connect'))
  expect(mocked.trustServerHostKey).toHaveBeenCalledWith('web', 'SHA256:abc')
  expect(useServersStore.getState().status.web.state).toBe('online')
})

it('reboots only after the name is typed', async () => {
  await render(<PowerDialog server={server('web')} restart onClose={vi.fn()} />)
  expect(button('Reboot').disabled).toBe(true)
  await type(document.querySelector('input')!, 'we')
  expect(button('Reboot').disabled).toBe(true)
  await type(document.querySelector('input')!, 'web')
  await click(button('Reboot'))
  expect(mocked.rebootServer).toHaveBeenCalledWith('web')
  expect(mocked.shutDownServer).not.toHaveBeenCalled()
})

it('drops a reading that arrives for an edited server', async () => {
  let answer!: (status: ServerStatus) => void
  mocked.checkServer.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  useServersStore.setState({ servers: [server('web')] })
  const check = useServersStore.getState().check('web')
  void useServersStore.getState().check('web')
  expect(mocked.checkServer).toHaveBeenCalledTimes(1)
  useServersStore.setState({ servers: [server('web', { host: 'elsewhere' })] })
  answer(reading())
  await check
  expect(useServersStore.getState().status).toEqual({})
})

it('keeps the other sessions when one closes', () => {
  const { openSession, closeSession, setSessionClosed } = useServersStore.getState()
  openSession('a')
  openSession('b')
  const [first, second] = useServersStore.getState().sessions
  closeSession(second.id)
  expect(useServersStore.getState()).toMatchObject({ activeSessionId: first.id, drawerOpen: true })
  setSessionClosed(first.id, true)
  expect(useServersStore.getState().sessions[0].closed).toBe(true)
  closeSession(first.id)
  expect(useServersStore.getState()).toMatchObject({ activeSessionId: null, drawerOpen: false })
})
