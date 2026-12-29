import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { usePortChecks } from '@/store/portChecks'
import { useServersStore, type Server, type ServerStatus, type SessionState } from '@/store/servers'
import { useTablePrefs } from '@/store/tablePrefs'
import { useUIStore } from '@/store/ui'
import { readServerRefresh, SERVER_REFRESH_KEY } from '@/store/ui.persistence'
import { AllServersView } from './AllServersView'
import { GroupsView } from './GroupsView'
import { connectionHealth } from './health'
import { KeysView } from './KeysView'
import { PowerDialog } from './PowerDialog'
import { ServerDialog } from './ServerDialog'
import { ServersApp, ServersStatusBar } from './ServersApp'
import { ServersSidebar } from './ServersSidebar'
import { usePublicIP } from './publicIP'
import { SessionDrawer } from './SessionDrawer'
import { TelnetView } from './TelnetView'
import { WorkspaceSwitch } from './WorkspaceSwitch'
import { readWorkspace } from '@/store/ui.persistence'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return {
    api: new Proxy(calls, {
      get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])),
    }),
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The picker needs these, and jsdom has neither.
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
Element.prototype.scrollIntoView = vi.fn()
const ui = useUIStore.getState()
const initial = useServersStore.getState()
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const publicIPInitial = usePublicIP.getState()
const PUBLIC = { ip: '198.51.100.20', family: 'IPv4', source: 'api.ipify.org', checkedAt: '2026-12-29T09:00:00Z', error: '' }

const server = (id: string, over: Partial<Server> = {}) =>
  model<Server>({
    id, name: id, host: `10.0.0.${id.length}`, port: 22, user: 'me', auth: 'password', keyPath: '',
    role: '', tags: [], ...over,
  })
const group = (name: string, ...serverIds: string[]) => ({ id: `id-${name}`, name, description: '', serverIds })
const reading = (over: Partial<ServerStatus> = {}) =>
  model<ServerStatus>({
    state: 'online', problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, platform: 'linux', os: 'Ubuntu',
    kernel: '', uptimeSeconds: 86_400, cpus: 2, cpuPercent: 5, memPercent: 5, memTotalBytes: 1, memUsedBytes: 1,
    disks: [{ mount: '/', percent: 88, totalBytes: 1, usedBytes: 1, availBytes: 0 }], failed: [], services: [], ...over,
  })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useUIStore.setState(ui, true)
  useServersStore.setState(initial, true)
  useTablePrefs.setState({ byKind: {} })
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  usePublicIP.setState(publicIPInitial, true)
  mocked.publicIP.mockResolvedValue(PUBLIC)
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
// Menus open on pointerdown, which jsdom does not have; the keyboard works too.
const openMenu = (label: string) =>
  act(async () => {
    const trigger = document.querySelector<HTMLElement>(`[aria-label^="${label}:"]`)!
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
const press = (key: string) =>
  act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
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
  await click(button('Databases'))
  expect(button('Databases').getAttribute('aria-pressed')).toBe('true')
  expect(button('Servers').getAttribute('aria-pressed')).toBe('false')
  expect(readWorkspace()).toBe('databases')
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
  await click(button('Total Servers 2'))
  await click(document.querySelector<HTMLElement>('tbody tr')!)
  expect(document.querySelector('aside')?.textContent).toContain('Disk is 88% full')
  expect(button('Reboot').disabled).toBe(false)
  await act(async () => useUIStore.getState().setGlobalReadOnly(true))
  for (const label of ['Shell', 'Reboot', 'Shut down']) expect(button(label).disabled).toBe(true)
  expect(button('View logs').disabled).toBe(false)
})

it('closes the details on a second click or on empty space, and on nothing else', async () => {
  useServersStore.setState({
    loaded: true,
    servers: [server('web'), server('db')],
    status: { web: reading(), db: reading() },
  })
  await render(<AllServersView />)
  const open = () => useServersStore.getState().selectedId
  const row = (i: number) => container.querySelectorAll<HTMLElement>('tbody tr')[i]
  const pressAndClick = (from: Element, to = from, moved = 0) =>
    act(async () => {
      from.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      to.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: moved }))
    })
  const toolbar = () => container.querySelector('h1')!.parentElement!
  const belowRows = () => container.querySelector('table')!.parentElement!

  await pressAndClick(row(0))
  expect(open()).toBe('web')
  expect(row(0).getAttribute('aria-selected')).toBe('true')
  await pressAndClick(row(0))
  expect(open()).toBeNull()
  expect(document.querySelector('aside')).toBeNull()
  expect(row(0).getAttribute('aria-selected')).toBe('false')

  await pressAndClick(row(1))
  await pressAndClick(row(0))
  expect(document.querySelector('aside')?.getAttribute('aria-label')).toBe('web')

  for (const empty of [belowRows, toolbar]) {
    await pressAndClick(row(0))
    await act(async () => useServersStore.getState().select('web'))
    await pressAndClick(empty())
    expect(open()).toBeNull()
  }

  await act(async () => useServersStore.getState().select('web'))
  const filter = container.querySelector('input')!
  const aside = document.querySelector('aside')!
  for (const el of [aside, aside.querySelector('h2')!, filter, button('Total Servers 2'), button('Copy IP of db'), container.querySelector('th')!, container.querySelector('section[aria-label=CPU]')!]) {
    await pressAndClick(el)
    expect(open()).toBe('web')
  }
  // Selecting the filter text and letting go beside it.
  await pressAndClick(filter, toolbar())
  expect(open()).toBe('web')
  await pressAndClick(belowRows(), belowRows(), 40)
  expect(open()).toBe('web')
  await pressAndClick(button('Reboot'))
  await pressAndClick(document.querySelector('[role=dialog]')!)
  expect(open()).toBe('web')
  await click(button('Cancel'))

  await click(button('Close'))
  expect(open()).toBeNull()
  expect(mocked.disconnectServer).not.toHaveBeenCalled()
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
  const { openSession, closeSession, setSessionState } = useServersStore.getState()
  openSession('a')
  openSession('b')
  const [first, second] = useServersStore.getState().sessions
  closeSession(second.id)
  expect(useServersStore.getState()).toMatchObject({ activeSessionId: first.id, drawerOpen: true })
  setSessionState(first.id, 'disconnected')
  expect(useServersStore.getState().sessions[0].state).toBe('disconnected')
  closeSession(first.id)
  expect(useServersStore.getState()).toMatchObject({ activeSessionId: null, drawerOpen: false })
})

const localKey = {
  name: 'Prod', path: '/keys/prod.pem', type: 'ssh-ed25519', fingerprint: 'SHA256:k', comment: '',
  publicKey: 'ssh-ed25519 AAAA Prod', inAgent: false, added: true, missing: false, encrypted: true,
}
const other = { ...localKey, name: '', path: '/home/me/.ssh/id', fingerprint: 'SHA256:o', added: false, encrypted: false }

it('adds a server with each way to sign in', async () => {
  const onClose = vi.fn()
  mocked.listLocalSSHKeys.mockResolvedValue([localKey])
  mocked.addServer.mockImplementation(async (s: Server) => ({ ...s, id: 'new' }))
  await render(<ServerDialog server={null} onClose={onClose} />)
  const field = (label: string) =>
    [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.querySelector('input')!
  const signIn = () => document.querySelector<HTMLElement>('[aria-label^="Sign in with:"]')!
  await openMenu('Sign in with')
  expect(menuItems().map((o) => o.textContent)).toEqual(['Private key file', 'SSH Agent', 'Password'])
  expect(menuItems().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
  await press('Escape')
  expect(menuItems()).toEqual([])
  expect(onClose).not.toHaveBeenCalled()
  await type(field('Host name'), '10.0.0.9')
  await type(field('User'), 'me')
  await openMenu('Saved key')
  await click(menuItems()[0])
  await type(field('Key passphrase'), 'phrase')
  await click(document.querySelector<HTMLElement>('button[type=submit]')!)
  expect(mocked.addServer).toHaveBeenLastCalledWith(
    expect.objectContaining({ host: '10.0.0.9', auth: 'key', keyPath: '/keys/prod.pem' }),
    'phrase',
  )
  expect(onClose).toHaveBeenCalled()

  await openMenu('Sign in with')
  await press('ArrowDown')
  await press('Enter')
  expect(signIn().textContent).toBe('SSH Agent')
  expect(document.querySelector('input[type=password]')).toBeNull()
  await click(document.querySelector<HTMLElement>('button[type=submit]')!)
  expect(mocked.addServer).toHaveBeenLastCalledWith(expect.objectContaining({ auth: 'agent' }), '')

  await openMenu('Sign in with')
  await click(menuItems()[2])
  expect(signIn().textContent).toBe('Password')
  await type(field('Password'), 'secret')
  await click(document.querySelector<HTMLElement>('button[type=submit]')!)
  expect(mocked.addServer).toHaveBeenLastCalledWith(expect.objectContaining({ auth: 'password' }), 'secret')
})

const submit = () => click(document.querySelector<HTMLElement>('[role=dialog] button[type=submit]')!)

it('adds, renames and removes an SSH key', async () => {
  await render(<KeysView />)
  await click(button('Add SSH Key'))
  mocked.pickPrivateKeyFile.mockResolvedValue('/keys/prod.pem')
  await click(button('Browse'))
  const [path, name] = document.querySelectorAll<HTMLInputElement>('[role=dialog] input')
  expect(path.value).toBe('/keys/prod.pem')
  await type(name, 'Prod')
  mocked.listLocalSSHKeys.mockResolvedValue([localKey, other])
  await submit()
  expect(mocked.addLocalSSHKey).toHaveBeenCalledWith('Prod', '/keys/prod.pem', '')

  const section = () => document.querySelector('[aria-label="Keys on this computer"]')!
  expect(section().textContent).toContain('Prod/keys/prod.pemssh-ed25519 · SHA256:k · Needs passphrase')
  // Only a key that was added here can be renamed or taken off the list.
  for (const label of ['Rename', 'Remove key']) {
    expect([...section().querySelectorAll('button')].filter((b) => b.textContent === label)).toHaveLength(1)
  }
  await click(button('Rename'))
  await type(document.querySelector<HTMLInputElement>('[role=dialog] input')!, 'Live')
  await submit()
  expect(mocked.renameLocalSSHKey).toHaveBeenCalledWith('SHA256:k', 'Live')
  await click(button('Remove key'))
  await click(button('Remove'))
  expect(mocked.removeLocalSSHKey).toHaveBeenCalledWith('SHA256:k')
})

it('makes a server sign in with a key, and only after the key is on it', async () => {
  mocked.listLocalSSHKeys.mockResolvedValue([localKey])
  mocked.listServers.mockResolvedValue([server('web')])
  mocked.updateServer.mockImplementation(async (s: Server) => s)
  mocked.checkServer.mockResolvedValue(reading())
  mocked.checkServerUpdates.mockResolvedValue({ manager: 'apt', packages: [], rebootRequired: false, checkedAt: '', note: '' })
  useServersStore.setState({ servers: [server('web'), server('off')], status: { web: reading() } })
  await render(<KeysView />)
  await click(button('Add to servers'))
  const box = (label: string) =>
    [...document.querySelectorAll('[role=dialog] label')].find((l) => l.textContent?.startsWith(label))!.querySelector('input')!
  // The offline server cannot take the key, but it can be told to use it.
  expect(document.querySelector('[role=dialog]')!.textContent).not.toContain('off')
  await click(box('Sign in with this key'))
  await click(box('web'))
  await type(document.querySelector<HTMLInputElement>('[role=dialog] input[type=password]')!, 'pw')

  mocked.installServerKey.mockRejectedValueOnce('denied')
  await click(button('Apply'))
  expect(mocked.updateServer).not.toHaveBeenCalled()
  await click(button('Apply'))
  expect(mocked.installServerKey).toHaveBeenLastCalledWith('web', 'SHA256:k')
  expect(mocked.updateServer).toHaveBeenCalledWith(expect.objectContaining({ id: 'web', auth: 'key', keyPath: '/keys/prod.pem' }))
  expect(mocked.setServerSecret).toHaveBeenCalledWith('web', 'pw')
})

it('offers only saved keys when adding a server', async () => {
  const plain = { ...localKey, name: 'Plain', path: '/keys/plain', fingerprint: 'SHA256:p', encrypted: false }
  mocked.listLocalSSHKeys.mockResolvedValue([other, localKey, plain])
  await render(<ServerDialog server={null} onClose={vi.fn()} />)
  const dialog = () => document.querySelector('[role=dialog]')!
  const passphrase = () => dialog().querySelector('input[type=password]')
  const pick = async (index: number) => {
    await openMenu('Saved key')
    const options = menuItems()
    expect(options.map((o) => o.textContent)).toEqual(['Prod', 'Plain'])
    await click(options[index])
  }
  expect(dialog().textContent).toContain('Choose a saved key')
  expect(passphrase()).toBeNull()
  await pick(0)
  expect(passphrase()).not.toBeNull()
  await pick(1)
  expect(passphrase()).toBeNull()
  expect(button('Browse')).toBeUndefined()
  expect(dialog().innerHTML).not.toMatch(/\/keys\/|\.ssh|ssh-keys/)
})

it('says where to add a key when none is saved', async () => {
  mocked.listLocalSSHKeys.mockResolvedValue([other])
  await render(<ServerDialog server={null} onClose={vi.fn()} />)
  expect(document.body.textContent).toContain('No saved SSH keys available. Please add a key from Keys and access.')
  await type(document.querySelectorAll<HTMLInputElement>('[role=dialog] input')[0], 'h')
  await type(document.querySelectorAll<HTMLInputElement>('[role=dialog] input')[2], 'me')
  expect(document.querySelector<HTMLButtonElement>('[role=dialog] button[type=submit]')!.disabled).toBe(true)
})

it('keeps the key of a server when it is not in the saved list', async () => {
  mocked.listLocalSSHKeys.mockResolvedValue([])
  mocked.updateServer.mockImplementation(async (s: Server) => s)
  await render(<ServerDialog server={server('web', { auth: 'key', keyPath: '/old/key' })} onClose={vi.fn()} />)
  expect(document.body.textContent).toContain('Current key, not in the saved list')
  await submit()
  expect(mocked.updateServer).toHaveBeenCalledWith(expect.objectContaining({ keyPath: '/old/key' }))
})

it('names the connection alone, whatever the disks say', () => {
  const states = [reading(), reading({ state: 'disconnected' }), reading({ state: 'auth' }), reading({ state: 'hostkey' }), undefined]
  expect(states.map((s) => connectionHealth(s).label)).toEqual(['Online', 'Offline', 'Offline', 'Confirm key', 'Checking…'])
})

it('counts servers in the status bar without naming them', async () => {
  useServersStore.setState({ servers: [server('full'), server('out')], status: { full: reading(), out: reading({ state: 'offline' }) } })
  await render(<ServersStatusBar />)
  expect(container.textContent).toBe('1 of 2 servers reachable0 SSH sessions open')
  await act(async () => useServersStore.setState((s) => ({ status: { ...s.status, full: reading({ state: 'offline' }) } })))
  expect(container.textContent).toContain('0 of 2 servers reachable')
})

it('changes, remembers and shows the refresh interval', async () => {
  useServersStore.setState({
    servers: [server('web')],
    loaded: true,
    status: { web: reading() },
    lastRead: { web: new Date().toISOString() },
  })
  mocked.checkServerUpdates.mockResolvedValue({ packages: [] })
  mocked.checkServer.mockResolvedValue(reading({ checkedAt: new Date().toISOString() }))
  await render(<AllServersView />)
  const trigger = () => container.querySelector<HTMLElement>('[aria-label^="Refresh interval"]')!
  expect(trigger().textContent).toBe('10 Seconds')
  expect(container.textContent).not.toContain('not yet')
  await openMenu('Refresh interval')
  const options = menuItems()
  expect(options.map((o) => o.textContent)).toEqual(['10 Seconds', '25 Seconds', '1 Minute', '5 Minutes', '10 Minutes'])
  await click(options[3])
  expect(trigger().textContent).toBe('5 Minutes')
  expect(readServerRefresh()).toBe(300)
  await click(button('Refresh Now')!)
  // Not a retry: that would sign in again where the user logged out.
  expect(mocked.checkServer).toHaveBeenCalledWith('web', false)
})

it('falls back to 10 seconds without a valid saved interval', () => {
  expect(readServerRefresh()).toBe(10)
  localStorage.setItem(SERVER_REFRESH_KEY, '3')
  expect(readServerRefresh()).toBe(10)
})

it('disconnects one server, asking first when it has open sessions', async () => {
  const session = (id: string, serverId: string, state: SessionState = 'connected') => ({ id, serverId, number: 1, startedAt: '', state })
  useServersStore.setState({
    servers: [server('web'), server('db'), server('off')],
    loaded: true,
    status: { web: reading(), db: reading(), off: reading({ state: 'offline' }) },
    sessions: [session('1', 'web'), session('2', 'web'), session('3', 'db', 'disconnected')],
  })
  mocked.checkServer.mockResolvedValue(reading({ state: 'disconnected' }))
  await render(<AllServersView />)
  const row = (name: string) => [...container.querySelectorAll<HTMLElement>('tbody tr')].find((tr) => tr.querySelector('.font-medium')?.textContent === name)!
  const inPanel = async (name: string) => {
    await click(row(name))
    return container.querySelector<HTMLButtonElement>(`aside [aria-label="Disconnect ${name}"]`)!
  }
  expect(await inPanel('off')).toBeNull()

  await click(await inPanel('web'))
  expect(mocked.disconnectServer).not.toHaveBeenCalled()
  const dialog = document.querySelector('[role=alertdialog]')!
  expect(dialog.textContent).toContain('All 2 open SSH sessions close')
  await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Disconnect')!)
  expect(mocked.disconnectServer.mock.calls).toEqual([['web']])
  expect(useServersStore.getState().status.web.state).toBe('disconnected')
  expect(useServersStore.getState().status.db.state).toBe('online')
  expect(useServersStore.getState().servers).toHaveLength(3)
  expect(container.querySelector('aside [aria-label="Connect web"]')).not.toBeNull()
  expect(row('web').textContent).toContain('Offline')

  await click(await inPanel('db'))
  expect(mocked.disconnectServer).toHaveBeenLastCalledWith('db')
})

it('connects once from the panel, and never from a table row', async () => {
  useServersStore.setState({
    servers: [server('web'), server('locked')],
    loaded: true,
    selectedId: 'web',
    status: { web: reading({ state: 'disconnected' }), locked: reading({ state: 'auth' }) },
  })
  let answer!: (s: ServerStatus) => void
  mocked.checkServer.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  mocked.checkServerUpdates.mockResolvedValue({ packages: [] })
  await render(<AllServersView />)
  const buttons = (name = 'web') => [...container.querySelectorAll<HTMLButtonElement>(`[aria-label$="onnect ${name}"]`)]
  const labels = () => buttons().map((b) => b.textContent)
  expect(container.querySelector('tbody button:not([title="Copy IP"])')).toBeNull()
  expect(labels()).toEqual(['Connect'])

  await click(buttons()[0])
  await click(buttons()[0])
  void useServersStore.getState().connect('web')
  expect(mocked.checkServer.mock.calls).toEqual([['web', true]])
  expect(labels()).toEqual(['Connecting…'])
  expect(buttons().every((b) => b.disabled)).toBe(true)
  await act(async () => answer(reading()))
  expect(labels()).toEqual(['Disconnect'])

  // A server that asks for its password is not connected.
  await act(async () => useServersStore.getState().select('locked'))
  await click(buttons('locked')[0])
  await act(async () => answer(reading({ state: 'auth', needs: 'password', problem: 'Enter the password' })))
  expect(useServersStore.getState().selectedId).toBe('locked')
  expect(buttons('locked').map((b) => b.textContent)).toEqual(['Connect'])
  expect(container.querySelector('aside input[type=password]')).not.toBeNull()
})

it('keeps showing a server as connected when it could not be disconnected', async () => {
  useServersStore.setState({ servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading() } })
  mocked.disconnectServer.mockRejectedValue('a task is still running')
  await render(<AllServersView />)
  await click(container.querySelector<HTMLElement>('[aria-label="Disconnect web"]')!)
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Disconnect web"]')!.disabled).toBe(false)
})

it('chooses groups, suggests roles, and still takes any role', async () => {
  useServersStore.setState({ servers: [server('a')], groups: [group('Production', 'a'), group('Staging')] })
  mocked.addServer.mockResolvedValue(server('new'))
  const onClose = vi.fn()
  await render(<ServerDialog server={null} onClose={onClose} />)
  const field = (label: string) => document.querySelector<HTMLInputElement>(`[role=combobox][aria-label="${label}"]`)!
  const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')].map((o) => o.textContent)
  await openMenu('Groups')
  const boxes = [...document.querySelectorAll<HTMLElement>('[role=menuitemcheckbox]')]
  expect(boxes.map((b) => b.textContent)).toEqual(['Production', 'Staging'])
  await click(boxes[0])
  await click(boxes[1])
  expect(document.querySelector('[aria-label="Groups: Production, Staging"]')).toBeTruthy()
  await press('Escape')
  const role = field('Role')
  await act(async () => role.focus())
  await type(role, 'data')
  expect(options()).toEqual(['Database'])
  await press('Escape')
  expect(onClose).not.toHaveBeenCalled()
  await type(role, 'My role')
  expect(role.value).toBe('My role')
  await type(role, '')
  await press('Escape')

  await click(document.querySelector<HTMLElement>('[aria-label="Show role options"]')!)
  expect(options()).toContain('Load balancer')
  await click(document.querySelectorAll<HTMLElement>('[role=option]')[1])
  expect(field('Role').value).toBe('Database')
  expect(document.querySelector('datalist, select')).toBeNull()
})

it('hides, shows, reorders and resets the server columns', async () => {
  useServersStore.setState({
    servers: [server('b', { role: 'Web', tags: ['x', 'y'] }), server('a')],
    groups: [group('Live', 'b')],
    loaded: true,
    status: { b: reading({ lastConnectedAt: '2026-01-02T03:04:05Z' }), a: reading({ lastConnectedAt: '' }) },
  })
  await render(<AllServersView />)
  const heads = () => [...container.querySelectorAll('th')].map((th) => th.textContent)
  const standard = ['Server', 'CPU', 'RAM', 'Disk', 'Group']
  expect(heads()).toEqual(standard)

  await click(button('Columns'))
  const item = (label: string) => [...document.querySelectorAll('li[draggable]')].find((li) => li.textContent === label)!
  const box = (label: string) => item(label).querySelector('input')!
  expect([...document.querySelectorAll('li[draggable]')].map((li) => li.textContent)).toEqual([
    'Server', 'CPU', 'RAM', 'Disk', 'Group', 'IP Address', 'Role', 'Updates', 'OS', 'Uptime', 'Last Connected', 'Tags',
  ])
  const setData = vi.fn()
  const drag = async (from: string, to: string) => {
    for (const [type, label] of [['dragstart', from], ['dragover', to], ['drop', to]]) {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { setData } })
      await act(async () => item(label).dispatchEvent(event))
    }
  }
  // Moving a column first must not bring the hidden ones out.
  await drag('CPU', 'Server')
  expect(setData).toHaveBeenCalledOnce()
  expect(heads()).toEqual(['CPU', 'Server', 'RAM', 'Disk', 'Group'])
  for (const label of ['Tags', 'Role', 'Last Connected', 'RAM']) await click(box(label))
  expect(heads()).toEqual(['CPU', 'Server', 'Disk', 'Group', 'Role', 'Last Connected', 'Tags'])
  const row = (name: string) => [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.font-medium')?.textContent === name)!
  expect(row('b').textContent).toMatch(/Live.*x, y/)
  expect(row('a').textContent).toContain('Never')
  expect(row('b').textContent).toContain('Warning')
  // It is what the next start reads.
  expect(JSON.parse(localStorage.getItem('klustr.tablePrefs')!).state.byKind['server-manager/resources'].order[0]).toBe('cpu')

  // Sorting, selecting and filtering go on working.
  await click([...container.querySelectorAll<HTMLElement>('th button')].find((b) => b.textContent === 'Server')!)
  expect([...container.querySelectorAll('tbody tr td:nth-child(2) .font-medium')].map((n) => n.textContent)).toEqual(['a', 'b'])
  await click(row('a') as HTMLElement)
  expect(useServersStore.getState().selectedId).toBe('a')

  for (const label of ['CPU', 'Role', 'Disk', 'Last Connected', 'Group', 'Tags']) await click(box(label))
  expect(heads()).toEqual(['Server'])
  expect(box('Server').disabled).toBe(true)

  await click(button('Reset'))
  expect(heads()).toEqual(standard)
})

it('has no page for SSH sessions, which the terminal panel starts itself', async () => {
  useUIStore.setState({ sidebarMode: 'full' } as never)
  useServersStore.setState({ servers: [server('a')], loaded: true, status: { a: reading() } })
  await render(<><ServersSidebar /><SessionDrawer /></>)
  expect([...container.querySelectorAll('nav button')].map((b) => b.querySelector('span')?.textContent)).toEqual([
    'Servers', 'All servers', 'Server Groups', 'File manager', 'Services', 'Updates', 'Telnet', 'Runbooks', 'Keys and access', 'Logs',
  ])
  act(() => useServersStore.getState().setDrawerOpen(true))
  expect(useServersStore.getState().drawerOpen).toBe(false)
})

it('folds the navigation group and lays the details out like the cluster side', async () => {
  useUIStore.setState({ sidebarMode: 'full' } as never)
  useServersStore.setState({
    servers: [server('web', { tags: ['eu'] }), server('db')],
    groups: [group('Live', 'db')],
    loaded: true, selectedId: 'web', status: { web: reading(), db: reading() },
  })
  await render(<><ServersSidebar /><AllServersView /></>)
  await click(button('Servers'))
  expect(container.querySelectorAll('nav button')).toHaveLength(1)
  await click(button('Servers'))
  expect(container.textContent).not.toContain('across all groups')
  const panel = () => container.querySelector('aside#server-detail-panel')!
  expect([...panel().querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Usage', 'System', 'Services', 'Connection'])
  expect(container.querySelector('[aria-label="Resize server details"]')!.getAttribute('aria-controls')).toBe('server-detail-panel')
  await click(button('Expand server details'))
  expect(container.querySelector('[aria-label="Resize server details"]')).toBeNull()
  await click(button('Restore split view'))
  await act(async () => void panel().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(panel()).toBeNull()
  await type(container.querySelector<HTMLInputElement>('[aria-label="Filter by name, IP or tag"]')!, 'eu')
  expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
  await click(button('Clear filter'))
  expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
})

it('shows the remote end, then this computer’s public and LAN addresses', async () => {
  useServersStore.setState({
    servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading({ connectedFrom: '203.0.113.7', lanIP: '192.168.1.100' }) },
  })
  await render(<AllServersView />)
  const connection = () => [...container.querySelectorAll('aside section')].at(-1)!.textContent
  expect(connection()).toContain('Remote Userme' + 'Remote Address10.0.0.3SSH Port22Public IP Address198.51.100.20Local System (LAN) IP192.168.1.100')
  // What the server saw is not shown as this computer's public address.
  expect(connection()).not.toContain('203.0.113.7')
  expect(mocked.publicIP).toHaveBeenCalledTimes(1)
  expect(mocked.publicIP).toHaveBeenCalledWith(false)
  await act(async () => useServersStore.setState({ status: { web: reading({ connectedFrom: '198.51.100.4', lanIP: '10.0.0.5' }) } }))
  expect(connection()).toContain('SSH Port22Public IP Address198.51.100.20Local System (LAN) IP10.0.0.5')
  await act(async () => useServersStore.setState({ status: { web: reading({ state: 'disconnected', connectedFrom: '', lanIP: '' }) } }))
  expect(connection()).toContain('SSH Port22Public IP Address198.51.100.20Local System (LAN) IPUnknown')
  // Kept, not asked again on every reading.
  expect(mocked.publicIP).toHaveBeenCalledTimes(1)
})

it('alerts about a server that goes away, checks it again, and drops the alert once it is back', async () => {
  useServersStore.setState({ servers: [server('web'), server('db')], loaded: true, status: { web: reading({ disks: [] }), db: reading() } })
  await render(<AllServersView />)
  expect(container.querySelector('h2')!.textContent).toBe('Infrastructure Resource Utilization')
  const alerts = () => [...container.querySelectorAll('[aria-label="Active alerts"] li')].map((li) => li.textContent)
  expect(alerts()).toEqual(['dbDisk is 88% fullFree up space'])

  const away = reading({ state: 'offline', problem: 'timeout', disks: [], checkedAt: new Date().toISOString() })
  mocked.checkServer.mockResolvedValue(away)
  await act(async () => useServersStore.getState().check('web'))
  expect(alerts()[0]).toMatch(/^webNot reachable since .+Check connection$/)
  expect(container.textContent).toContain('Live totals from 1 of 2 servers. 1 server not connected, left out.')
  const since = useServersStore.getState().offlineSince.web
  mocked.checkServer.mockResolvedValue({ ...away, checkedAt: '2099-01-01T00:00:00Z' })
  await act(async () => useServersStore.getState().check('web'))
  expect(useServersStore.getState().offlineSince.web).toBe(since)

  mocked.checkServer.mockResolvedValue(reading({ disks: [] }))
  mocked.checkServerUpdates.mockResolvedValue({ packages: [] })
  await click(button('Check connection: web'))
  expect(mocked.checkServer).toHaveBeenLastCalledWith('web', true)
  expect(alerts()).toHaveLength(1)

  await click(button('Free up space: db'))
  expect(container.querySelector('aside')!.getAttribute('aria-label')).toBe('db')
})

it('shows the resources of each server and filters them by status', async () => {
  const GIB = 1024 ** 3
  const own = { device: '', fsType: '', network: false, problem: '' }
  const disks = [
    { ...own, mount: '/', percent: 20, totalBytes: 100 * GIB, usedBytes: 20 * GIB, availBytes: 80 * GIB },
    { ...own, mount: '/data', percent: 90, totalBytes: 100 * GIB, usedBytes: 90 * GIB, availBytes: 10 * GIB },
  ]
  const usage = { cpus: 4, cpuPercent: 50, memPercent: 25, memTotalBytes: 16 * GIB, memUsedBytes: 4 * GIB }
  useServersStore.setState({
    servers: [server('ok'), server('full'), server('gone'), server('left')],
    groups: [group('Live', 'ok')],
    loaded: true,
    status: {
      ok: reading({ ...usage, disks: disks.slice(0, 1) }),
      full: reading({ ...usage, disks }),
      gone: reading({ state: 'offline', disks: [], cpuPercent: -1, memPercent: -1 }),
      left: reading({ state: 'disconnected', disks: [], cpuPercent: -1, memPercent: -1 }),
    },
    updates: { ok: { data: { packages: [{}] }, error: null, checking: false } } as never,
  })
  await render(<AllServersView />)
  const rows = () => [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
  expect(rows()).toEqual([
    ['okOnline10.0.0.2', '50%2 / 4 cores', '25%4.0 GiB / 16 GiB', '20%20 GiB / 100 GiB', 'Live'],
    ['fullWarning10.0.0.4', '50%2 / 4 cores', '25%4.0 GiB / 16 GiB', '55%110 GiB / 200 GiB', 'Ungrouped'],
    ['goneOffline10.0.0.4', '—', '—', '—', 'Ungrouped'],
    ['leftOffline10.0.0.4', '—', '—', '—', 'Ungrouped'],
  ])
  expect(container.querySelector('[title="Disk /data is 90% full"]')).not.toBeNull()
  for (const [tab, names] of [
    ['Online 1', ['ok']], ['Warning 1', ['full']], ['Offline 2', ['gone', 'left']], ['Total Servers 4', ['ok', 'full', 'gone', 'left']],
  ] as const) {
    await click(button(tab))
    expect([...container.querySelectorAll('tbody .font-medium')].map((n) => n.textContent)).toEqual(names)
    expect(button(tab).getAttribute('aria-pressed')).toBe('true')
  }
})

it('shows every mounted disk, and says when one is gone or cannot be read', async () => {
  const GIB = 1024 ** 3
  const disk = (mount: string, over = {}) => ({
    mount, device: '/dev/sdb1', fsType: 'ext4', network: false, percent: 45, problem: '',
    totalBytes: 1000 * GIB, usedBytes: 450 * GIB, availBytes: 550 * GIB, ...over,
  })
  useServersStore.setState({ servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading() } })
  mocked.checkServerUpdates.mockResolvedValue({ packages: [] })
  await render(<AllServersView />)
  const usage = () => container.querySelector('aside section')!.textContent
  const read = async (disks: object[]) => {
    mocked.checkServer.mockResolvedValue(reading({ checkedAt: new Date().toISOString(), disks: disks as never }))
    await act(async () => useServersStore.getState().check('web'))
  }
  await read([disk('/')])
  await read([disk('/'), disk('/my data'), disk('/mnt/nas', { network: true, percent: -1, problem: 'Not responding' })])
  expect(usage()).toContain('Disk /my data45%450 GiB used · 550 GiB available · 1000 GiB total')
  expect(usage()).toContain('Disk /mnt/nas–Cannot be read: Not responding')
  expect(container.querySelector('[aria-label="Active alerts"]')!.textContent).toContain('Disk /mnt/nas cannot be read: Not responding')

  await read([disk('/'), disk('/mnt/nas', { network: true })])
  expect(usage()).toContain('Disk /my data is no longer mounted, since')
  await read([disk('/'), disk('/my data')])
  expect(usage()).not.toContain('/my data is no longer')
  expect(usage()).toContain('Disk /mnt/nas is no longer mounted, since')
  await click(button('Dismiss the note about /mnt/nas'))
  await read([disk('/'), disk('/my data')])
  expect(usage()).not.toContain('no longer mounted')
})

it('manages groups without touching the servers in them', async () => {
  const servers = [server('web'), server('db'), server('ci')]
  let groups = [group('Production', 'web', 'db')]
  mocked.listServerGroups.mockImplementation(async () => groups)
  useServersStore.setState({
    servers, groups, loaded: true, status: { web: reading({ disks: [] }), db: reading({ state: 'offline', disks: [] }) },
  })
  await render(<GroupsView />)
  const cells = () => [...container.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 5).map((d) => d.textContent))
  expect(cells()).toEqual([['Production', '2', '1', '0', '1']])
  expect(container.textContent).toContain('1 group, 1 ungrouped server')

  await click(button('Create Group'))
  const nameField = () => document.querySelector<HTMLInputElement>('[role=dialog] input[placeholder=Production]')!
  expect(document.querySelector('[role=dialog] [role=combobox], [role=listbox]')).toBeNull()
  expect(button('Create group').disabled).toBe(true)
  await type(nameField(), '   ')
  expect(button('Create group').disabled).toBe(true)
  await type(nameField(), 'production')
  mocked.saveServerGroup.mockRejectedValueOnce(new Error('a group named "Production" already exists'))
  await click(button('Create group'))
  await act(() => new Promise((resolve) => setTimeout(resolve)))
  expect(document.querySelector('[role=dialog]')!.textContent).toContain('a group named "Production" already exists')
  await type(nameField(), 'Builds')
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input[type=checkbox]')]
  await click(boxes()[3])
  mocked.saveServerGroup.mockResolvedValue(group('Builds', 'ci'))
  groups = [group('Builds', 'ci'), ...groups]
  await click(button('Create group'))
  expect(mocked.saveServerGroup).toHaveBeenCalledWith({ id: '', name: 'Builds', description: '', serverIds: ['ci'] })
  expect(cells()).toHaveLength(2)

  await click(button('Add servers to Production'))
  expect(boxes().map((b) => [b.checked, b.disabled])).toEqual([[false, false], [true, true], [true, true], [false, false]])
  await click(boxes()[0])
  groups = [groups[0], group('Production', 'web', 'db', 'ci')]
  await click(button('Add 1 server'))
  expect(mocked.addServersToGroup).toHaveBeenCalledWith('id-Production', ['ci'])
  expect(cells()[1].slice(0, 2)).toEqual(['Production', '3'])

  await click(button('View Production'))
  groups = [groups[0], group('Production', 'web', 'ci')]
  await click(button('Remove db from Production'))
  expect(mocked.removeServerFromGroup).toHaveBeenCalledWith('id-Production', 'db')
  expect(cells().map((c) => c[0]).join()).not.toContain('db')
  await click(button('Back to all groups'))

  await click(button('Delete Production'))
  expect(document.querySelector('[role=alertdialog]')!.textContent).toContain(
    'Are you sure you want to delete this group? All servers assigned to this group will remain in your Server List. Only the group and its assignments will be removed.',
  )
  expect(mocked.removeServerGroup).not.toHaveBeenCalled()
  groups = [groups[0]]
  await click(button('Delete group'))
  expect(mocked.removeServerGroup).toHaveBeenCalledWith('id-Production')
  expect(cells()).toHaveLength(1)
  expect(useServersStore.getState().servers).toBe(servers)
  expect(mocked.removeServer).not.toHaveBeenCalled()
  expect(mocked.updateServer).not.toHaveBeenCalled()
})

it('has no group filter in the header, only the Server Groups page', async () => {
  const groups = [group('Live', 'web')]
  mocked.listServerGroups.mockResolvedValue(groups)
  useUIStore.setState({ sidebarMode: 'full' } as never)
  useServersStore.setState({ servers: [server('web'), server('db')], groups, loaded: true, view: 'all' })
  await render(<ServersApp />)
  expect(container.querySelector('header')!.textContent).not.toMatch(/group/i)
  expect(container.querySelector('header [aria-haspopup=menu][aria-label*="group"]')).toBeNull()
  expect(container.querySelector('aside')!.textContent).toContain('Server Groups')
})

it('lists every server whatever its group, and leaves groups out of the details', async () => {
  useServersStore.setState({
    servers: [server('web', { role: 'Web', tags: ['eu'] }), server('db')], groups: [group('Live', 'web')], loaded: true, selectedId: 'web', status: {},
  })
  await render(<AllServersView />)
  expect([...container.querySelectorAll('tbody tr')].map((r) => r.lastElementChild!.textContent)).toEqual(['Live', 'Ungrouped'])
  const connection = [...container.querySelectorAll('aside section')].at(-1)!
  expect(connection.textContent).toMatch(/Last Updated.*Remote User.*Remote Address.*SSH Port.*Public IP Address.*Local System \(LAN\) IP.*Role.*Tags/)
  expect(connection.textContent).not.toMatch(/Group|Live/)
})

it('shows updates and a due reboot in the details, not as a filter', async () => {
  const system = () => [...container.querySelectorAll('aside section')].find((x) => x.querySelector('h3')?.textContent === 'System')!
  const show = (over: object) =>
    act(async () =>
      useServersStore.setState({
        updates: { web: { data: { manager: 'apt', packages: [], rebootRequired: false, checkedAt: '', note: '', ...over }, error: null, checking: false } } as never,
      }),
    )
  useServersStore.setState({ servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading() } })
  await render(<AllServersView />)
  expect(system().textContent).toContain('System UpdatesChecking…Security UpdatesChecking…RebootChecking…')
  await show({})
  expect(system().textContent).toContain('System UpdatesUp to dateSecurity UpdatesUp to dateRebootNot needed')
  expect(system().querySelectorAll('.text-emerald-600')).toHaveLength(2)
  await show({ packages: [{ security: true }, {}, {}], rebootRequired: true })
  expect(system().textContent).toContain('System Updates2 Packages PendingSecurity Updates1 Security Update PendingRebootNeeded')
  expect([...system().querySelectorAll('.text-amber-600')].map((x) => x.textContent)).toEqual(['2 Packages Pending', 'Needed'])
  expect(system().querySelector('.text-destructive')!.textContent).toBe('1 Security Update Pending')
  await show({ packages: [{ security: true }, { security: true }] })
  expect(system().textContent).toContain('System UpdatesUp to dateSecurity Updates2 Security Updates Pending')
  // dnf tells neither.
  await show({ manager: 'dnf' })
  expect(system().textContent).toContain('System UpdatesUp to dateSecurity UpdatesUnable to checkRebootUnable to check')

  const unable = 'System UpdatesUnable to checkSecurity UpdatesUnable to checkRebootUnable to check'
  await show({ manager: '' })
  expect(system().textContent).toContain(unable)
  // An earlier reading does not outlive a failure to read again.
  await show({})
  await act(async () => useServersStore.setState((s) => ({ updates: { web: { ...s.updates.web, error: 'apt could not list the updates' } } })))
  expect(system().textContent).toContain(unable)
  await show({})
  await act(async () => useServersStore.setState({ status: { web: reading({ state: 'offline', problem: 'timeout' }) } }))
  expect(system().textContent).toContain(unable)
  expect(container.textContent).not.toContain('Needs Updates')
})

it('shows the saved SSH port directly beneath the remote address', async () => {
  useServersStore.setState({ servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading() } })
  await render(<AllServersView />)
  const connection = () => [...container.querySelectorAll('aside section')].find((x) => x.querySelector('h3')?.textContent === 'Connection')!.textContent
  expect(connection()).toContain('Remote Address10.0.0.3SSH Port22Public IP Address')
  await act(async () => useServersStore.setState({ servers: [server('web', { port: 2222 })] }))
  expect(connection()).toContain('Remote Address10.0.0.3SSH Port2222Public IP Address')
})

it('copies the remote address, port, public IP and LAN address each on its own', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  useServersStore.setState({
    servers: [server('web')], loaded: true, selectedId: 'web',
    status: { web: reading({ connectedFrom: '203.0.113.7', lanIP: '192.168.1.100' }) },
  })
  await render(<AllServersView />)
  const copies = () => [...container.querySelectorAll<HTMLButtonElement>('aside section:last-of-type button[title=Copy]')]
  for (const copy of copies()) await click(copy)
  expect(writeText.mock.calls.flat()).toEqual(['10.0.0.3', '22', '198.51.100.20', '192.168.1.100'])

  await act(async () => useServersStore.setState({ servers: [server('web', { port: 2222 })], status: { web: reading({ connectedFrom: '', lanIP: '' }) } }))
  writeText.mockClear()
  for (const copy of copies()) await click(copy)
  expect(writeText.mock.calls.flat()).toEqual(['10.0.0.3', '2222', '198.51.100.20'])
})

it('copies the IP of a row without opening its server', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  useServersStore.setState({ servers: [server('web'), server('db', { host: '10.9.9.9' })], loaded: true, selectedId: null, status: {} })
  await render(<AllServersView />)
  const copies = [...container.querySelectorAll<HTMLButtonElement>('tbody button[title="Copy IP"]')]
  expect(copies.map((b) => b.getAttribute('aria-label'))).toEqual(['Copy IP of web', 'Copy IP of db'])
  await click(copies[1])
  expect(writeText.mock.calls).toEqual([['10.9.9.9']])
  await click(copies[0])
  expect(writeText).toHaveBeenLastCalledWith(server('web').host)
  expect(useServersStore.getState().selectedId).toBeNull()
  await click(container.querySelector<HTMLElement>('tbody tr')!)
  expect(useServersStore.getState().selectedId).toBe('web')
})

const answer = { host: 'db.test', port: 5432, address: '10.0.0.8', result: 'open', message: '', millis: 12.34, checkedAt: '2026-01-02T03:04:05Z' }
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)))

it('checks a port, and tells the ways it can fail apart', async () => {
  usePortChecks.setState({ results: {}, running: {} })
  await render(<TelnetView visible />)
  expect(button('Servers').getAttribute('aria-pressed')).toBe('true')
  const [host, port] = container.querySelectorAll('input')
  const check = button('Check Connectivity')
  expect(check.disabled).toBe(true)
  await type(host, ' db.test ')
  await type(port, '54a32')
  expect(port.value).toBe('5432')
  const run = async (reply: object) => {
    mocked.checkPort.mockResolvedValue({ ...answer, ...reply })
    await click(check)
    await settle()
    return container.querySelector('[role=status]')!
  }
  let result = await run({})
  expect(mocked.checkPort).toHaveBeenCalledWith('db.test', 5432, 5)
  expect(result.textContent).toContain('db.test (10.0.0.8)Port Number5432Connection StatusConnection SuccessfulResponse Time12.3 ms')
  expect(result.querySelector('.text-emerald-600')).not.toBeNull()
  result = await run({ result: 'refused', message: 'The host refused the connection.' })
  expect(result.textContent).toMatch(/Connection Failed.*The host refused/)
  expect(result.querySelector('.text-destructive')).not.toBeNull()
  result = await run({ result: 'timeout' })
  expect(result.textContent).toContain('Connection Timeout')
  result = await run({ result: 'dns', address: '', millis: -1 })
  expect(result.textContent).toMatch(/Connection Failed.*Response Time—/)
  await type(port, '70000')
  expect(check.disabled).toBe(true)
})

it('checks every server on its own, and none twice at once', async () => {
  usePortChecks.setState({ results: {}, running: {} })
  const servers = [server('web', { host: 'web.test' }), server('db', { host: 'db.test', port: 2222 }), server('ci', { host: 'ci.test', port: 0 })]
  useServersStore.setState({ servers, loaded: true })
  const done: Record<string, (reply: object) => void> = {}
  mocked.checkPort.mockImplementation((host: string, port: number) =>
    new Promise((resolve) => { done[host] = (reply) => resolve({ ...answer, host, port, ...reply }) }))
  await render(<TelnetView visible />)
  const cells = () => [...container.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 6).map((d) => d.textContent))
  expect(cells()[1]).toEqual(['2', 'db', 'db.test', '2222', 'Not checked', '—'])

  await click(button('Check All Servers'))
  expect(mocked.checkPort.mock.calls).toEqual([['web.test', 22, 5], ['db.test', 2222, 5], ['ci.test', 22, 5]])
  await act(async () => done['db.test']({ result: 'timeout', millis: 5000 }))
  await act(async () => done['web.test']({}))
  await settle()
  expect(cells().map((c) => c.slice(4))).toEqual([['Reachable', '12.3 ms'], ['UnreachableTimed out', '5000.0 ms'], ['Checking…', '—']])
  const again = () => [...container.querySelectorAll<HTMLButtonElement>('tbody button')]
  expect(again().map((b) => b.disabled)).toEqual([false, false, true])

  await click(again()[1])
  void usePortChecks.getState().run('DB.test', 2222, 5)
  expect(mocked.checkPort).toHaveBeenCalledTimes(4)
  await act(async () => { done['db.test']({}); done['ci.test']({ result: 'refused' }) })
  await settle()
  expect(cells().map((c) => c[4])).toEqual(['Reachable', 'Reachable', 'UnreachableConnection refused'])
  expect(useServersStore.getState().servers).toBe(servers)
  expect(mocked.checkServer).not.toHaveBeenCalled()
})

it('checks the API server of every cluster context', async () => {
  usePortChecks.setState({ results: {}, running: {} })
  const endpoint = (context: string, over = {}) => ({ context, cluster: `${context}-cluster`, host: `${context}.test`, port: 6443, proxy: false, problem: '', ...over })
  mocked.listClusterEndpoints.mockResolvedValue([endpoint('prod'), endpoint('stage', { proxy: true }), endpoint('bad', { host: '', port: 0, problem: 'The kubeconfig names no API server.' })])
  mocked.checkPort.mockImplementation(async (host: string, port: number) => ({ ...answer, host, port }))
  await render(<TelnetView visible />)
  await click(button('Cluster'))
  await settle()
  expect(container.textContent).toContain('prod.test:6443')
  await click(button('Check Connectivity'))
  await settle()
  expect(container.querySelector('[role=status]')!.textContent).toContain('Cluster Nameprod-clusterContextprodHost / IP Addressprod.test')
  mocked.checkPort.mockClear()
  await click(button('Check All Clusters'))
  await settle()
  expect(mocked.checkPort.mock.calls).toEqual([['prod.test', 6443, 5], ['stage.test', 6443, 5]])
  const status = [...container.querySelectorAll('tbody tr')].map((r) => r.querySelectorAll('td')[5].textContent)
  expect(status).toEqual(['Reachable', 'ReachableUses a proxy, which this direct test skips.', 'The kubeconfig names no API server.'])
})

it('lists updates again once the packages of a server changed, or after a failure', async () => {
  useServersStore.setState({ servers: [server('web')], loaded: true })
  const check = async (packageState: string) => {
    mocked.checkServer.mockResolvedValue(reading({ packageState, checkedAt: '' }))
    await act(async () => useServersStore.getState().check('web'))
    return mocked.checkServerUpdates.mock.calls.length
  }
  const read = { manager: 'apt', packages: [], rebootRequired: false, checkedAt: new Date().toISOString(), note: '' }
  mocked.checkServerUpdates.mockResolvedValue(read)
  expect(await check('1')).toBe(1)
  expect(await check('1')).toBe(1)
  mocked.checkServerUpdates.mockRejectedValue('apt could not list the updates')
  expect(await check('2')).toBe(2)
  expect(useServersStore.getState().updates.web.error).toBe('apt could not list the updates')
  mocked.checkServerUpdates.mockResolvedValue(read)
  expect(await check('2')).toBe(3)
  expect(useServersStore.getState().updates.web.error).toBeNull()
  expect(await check('2')).toBe(3)
})

it('says Not Available when no public IP service answers, and asks again on Refresh Now', async () => {
  mocked.publicIP.mockResolvedValue({ ip: '', family: '', source: '', checkedAt: '2026-12-29T09:00:00Z', error: 'No public IP service answered (api.ipify.org: timeout)' })
  useServersStore.setState({ servers: [server('web')], loaded: true, selectedId: 'web', status: { web: reading({ connectedFrom: '203.0.113.7', lanIP: '192.168.1.100' }) } })
  await render(<AllServersView />)
  const connection = () => [...container.querySelectorAll('aside section')].find((x) => x.querySelector('h3')?.textContent === 'Connection')!
  expect(connection().textContent).toContain('Public IP AddressNot AvailableLocal System (LAN) IP192.168.1.100')
  expect(connection().textContent).not.toContain('203.0.113.7')
  expect(connection().querySelector('[title*="api.ipify.org: timeout"]')).not.toBeNull()
  mocked.publicIP.mockResolvedValue(PUBLIC)
  mocked.checkServer.mockResolvedValue(reading({ connectedFrom: '203.0.113.7', lanIP: '192.168.1.100' }))
  mocked.checkServerUpdates.mockResolvedValue({ packages: [] })
  await click(button('Refresh Now')!)
  expect(mocked.publicIP).toHaveBeenLastCalledWith(true)
  expect(connection().textContent).toContain('Public IP Address198.51.100.20')
  expect(connection().querySelector('[title*="not necessarily your ISP"]')).not.toBeNull()
})
