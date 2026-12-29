import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { setProtected } from '@/store/protectedServers'
import { useServerFiles, type FileEntry, type FileLink, type Transfer } from '@/store/serverFiles'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { model } from '@/test/model'
import { centerApi } from './api'
import { CenterApp } from './CenterApp'
import { DedicatedFilesButton } from './DedicatedFilesButton'
import { followCenter, useCenterOpen } from './openState'
import { checkOf, direction, filterOf } from './queue'
import { useCenterStore } from './store'

const listeners = vi.hoisted(() => new Map<string, ((...args: unknown[]) => void)[]>())
vi.mock('@/lib/runtime', async (original) => ({
  ...(await original<object>()),
  EventsOn: (name: string, fn: (...args: unknown[]) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), fn])
    return () => listeners.set(name, (listeners.get(name) ?? []).filter((f) => f !== fn))
  },
}))
vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})
vi.mock('./api', () => ({ centerApi: { openWindow: vi.fn(), takeWanted: vi.fn(), openServer: vi.fn(), isOpen: vi.fn(), setTransfersAtOnce: vi.fn() } }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const server = (id: string) => model<Server>({ id, name: id, host: '10.0.0.5', port: 22, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const entry = (name: string): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, hidden: false, uid: '', gid: '', owner: '', group: '',
})
const link = (id: string, over: Partial<FileLink> = {}) => model<FileLink>({
  id: `sftp:${id}`, serverId: id, protocol: 'sftp', host: '10.0.0.5', port: 22, user: 'me', address: '10.0.0.5', state: 'connected',
  problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, certificate: { fingerprint: '', subject: '', expires: '' },
  try: 0, tries: 0, again: false, failure: null as unknown as FileLink['failure'], notice: '', lastConnected: '', revision: 1, ...over,
})
const transfer = (over: Partial<Transfer> = {}): Transfer => ({
  id: 't1', kind: 'copy', request: { fromId: 'sftp:web', fromDir: '/srv', names: ['web.txt'], toId: 'sftp:db', toDir: '/data', onConflict: '' },
  fromName: 'web', toName: 'db', state: 'running', counting: false, error: '', problems: [], current: 'web.txt', doneBytes: 50, totalBytes: 100,
  doneItems: 0, totalItems: 1, skippedItems: 0, bytesPerSecond: 10, secondsLeft: 5, startedAt: '2026-01-02T03:04:05Z', endedAt: '', ...over,
})
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), center: useCenterStore.getState(), ui: useUIStore.getState() }

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  listeners.clear()
  useServerFiles.setState(initial.files, true)
  useServersStore.setState({ ...initial.servers, servers: [server('web'), server('db')], loaded: true, load: () => Promise.resolve() }, true)
  useCenterStore.setState(initial.center, true)
  useUIStore.setState(initial.ui, true)
  useCenterOpen.setState({ open: false })
  vi.clearAllMocks()
  vi.mocked(centerApi.setTransfersAtOnce).mockResolvedValue(undefined)
  vi.mocked(centerApi.openWindow).mockResolvedValue(undefined)
  vi.mocked(centerApi.isOpen).mockResolvedValue(false)
  vi.mocked(centerApi.takeWanted).mockResolvedValue('')
  for (const list of [api.listServerEdits, api.listFileLinks, api.listServerTransfers, api.checkServerTransfer]) vi.mocked(list).mockResolvedValue([])
  vi.mocked(api.listApps).mockResolvedValue({ apps: [], defaults: {} })
  vi.mocked(api.listServerFiles).mockImplementation((id, dir) =>
    Promise.resolve({ path: dir || (id === '' ? '/home/u' : '/srv'), entries: [entry(id === '' ? 'mine.txt' : `${id.slice(5)}.txt`)] }))
  vi.mocked(api.openFileLink).mockImplementation((login) => Promise.resolve(link(login.serverId)))
  vi.mocked(api.closeFileLink).mockImplementation((id) => Promise.resolve(link(id.slice(5), { state: 'disconnected', revision: 9 })))
  vi.mocked(api.startServerTransfer).mockImplementation((request) => Promise.resolve(transfer({ request: request as Transfer['request'] })))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const show = () => act(async () => root.render(<CenterApp />))
const tell = (name: string, ...args: unknown[]) => act(async () => listeners.get(name)?.forEach((fn) => fn(...args)))
const pane = (side: string) => container.querySelector<HTMLElement>(`[data-side=${side}]`)!
const dialog = () => document.querySelector<HTMLElement>('[role=dialog],[role=alertdialog]')
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)
const press = (label: string, within?: ParentNode) => act(async () => void button(label, within)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const open = (side: 'first' | 'second', place: string) => act(async () => useCenterStore.getState().setPlace(side, place))
const names = (side: string) => [...pane(side).querySelectorAll('[data-name]')].map((e) => (e as HTMLElement).dataset.name)
const pick = (side: string, name: string) => act(async () => void pane(side).querySelector(`[data-name="${name}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const type = (within: ParentNode, value: string) => act(async () => {
  const input = within.querySelector('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

it('copies between this computer and a server, and between two servers', async () => {
  await show()
  expect(names('first')).toEqual(['mine.txt'])
  // Two times this computer: there is nothing to copy to.
  await pick('first', 'mine.txt')
  expect(button('Upload', pane('first'))!.disabled).toBe(true)
  await open('second', 'sftp:db')
  expect(names('second')).toEqual(['db.txt'])
  await press('Upload', pane('first'))
  expect(vi.mocked(api.startServerTransfer).mock.lastCall?.[0]).toMatchObject({ fromId: '', toId: 'sftp:db', names: ['mine.txt'] })
  await pick('second', 'db.txt')
  expect(button('Download', pane('second'))!.disabled).toBe(false)

  await open('first', 'sftp:web')
  await pick('first', 'web.txt')
  await press('Copy', pane('first'))
  expect(vi.mocked(api.startServerTransfer).mock.lastCall?.[0]).toMatchObject({ fromId: 'sftp:web', toId: 'sftp:db', names: ['web.txt'] })
  // To a server, that is a change.
  act(() => useUIStore.setState({ globalReadOnly: true }))
  expect(button('Copy', pane('first'))!.disabled).toBe(true)
})

it('opens straight into the two panels, without tabs', async () => {
  await show()
  expect(button('New tab')).toBeUndefined()
  expect(container.querySelector('[aria-label$=" tabs"], [aria-label^="Close tab"]')).toBeNull()
  expect(names('first')).toEqual(['mine.txt'])
  expect(names('second')).toEqual(['mine.txt'])
  expect(button('Left place: This computer')).toBeDefined()
})

it('keeps folder, selection and connection of a server that is left for another', async () => {
  await show()
  await open('first', 'sftp:web')
  await act(async () => useServerFiles.getState().go('first', '/srv/www'))
  await pick('first', 'web.txt')
  await open('first', 'sftp:db')
  expect(names('first')).toEqual(['db.txt'])
  await open('first', 'sftp:web')
  expect(useServerFiles.getState().panes.first).toMatchObject({ serverId: 'sftp:web', path: '/srv/www', selected: ['web.txt'], back: ['/srv'] })
  // The other side has a folder of its own on the same connection.
  await open('second', 'sftp:web')
  expect(useServerFiles.getState().panes.second).toMatchObject({ serverId: 'sftp:web', path: '/srv' })
  expect(vi.mocked(api.openFileLink)).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.closeFileLink)).not.toHaveBeenCalled()
})

it.each([
  ['now', { first: { place: 'sftp:web', path: '/srv/www' }, second: { place: '', path: '/data' } }],
  ['with tabs', { first: { tabs: [{ place: 'sftp:db', path: '/x' }, { place: 'sftp:web', path: '/srv/www' }], active: 1 }, second: { tabs: [{ place: '', path: '/data' }], active: 0 } }],
])('shows the last places again without signing in, as saved %s', async (_, sides) => {
  localStorage.setItem('klustr.transfers', JSON.stringify({ sides, atOnce: 5 }))
  vi.resetModules()
  const { useCenterStore: fresh } = await import('./store')
  useCenterStore.setState({ sides: fresh.getState().sides, atOnce: fresh.getState().atOnce })
  await show()
  expect(vi.mocked(api.openFileLink)).not.toHaveBeenCalled()
  expect(vi.mocked(centerApi.setTransfersAtOnce).mock.lastCall).toEqual([5])
  expect(pane('first').textContent).toContain('Not connected')
  expect(useServerFiles.getState().panes.second).toMatchObject({ path: '/data', home: '/home/u' })
  await press('Connect web', pane('first'))
  expect(useServerFiles.getState().panes.first).toMatchObject({ path: '/srv/www', home: '/srv', loaded: true })
  await act(async () => useServerFiles.getState().go('first', '/etc'))
  expect(JSON.parse(localStorage.getItem('klustr.transfers')!).sides).toEqual({ first: { place: 'sftp:web', path: '/etc' }, second: { place: '', path: '/data' } })
})

it('shows this computer when the last server was removed', async () => {
  useCenterStore.setState({ sides: { first: { place: 'sftp:gone', path: '/x' }, second: { place: '', path: '' } } })
  await show()
  expect(names('first')).toEqual(['mine.txt'])
})

it('disconnects one server only and says so', async () => {
  await show()
  await open('first', 'sftp:web')
  await open('second', 'sftp:db')
  await press('Disconnect web')
  expect(vi.mocked(api.closeFileLink).mock.calls).toEqual([['sftp:web']])
  expect(pane('first').textContent).toContain('Disconnected')
  expect(names('second')).toEqual(['db.txt'])
  await tell('servers:files-link', link('db', { state: 'connecting', again: true, revision: 5 }))
  expect(pane('second').textContent).toContain('Reconnecting…')
})

it('asks for the name before it replaces or deletes on a protected server', async () => {
  await show()
  await open('second', 'sftp:db')
  await press('Protect db')
  await pick('second', 'db.txt')
  await press('Delete', pane('second'))
  expect(button('Delete', dialog()!)!.disabled).toBe(true)
  await type(dialog()!, 'db')
  expect(button('Delete', dialog()!)!.disabled).toBe(false)
  await press('Cancel', dialog()!)

  vi.mocked(api.checkServerTransfer).mockResolvedValue(['mine.txt'])
  await pick('first', 'mine.txt')
  await press('Upload', pane('first'))
  expect(button('Replace', dialog()!)!.disabled).toBe(true)
  expect(button('Skip existing', dialog()!)!.disabled).toBe(false)
  await type(dialog()!, 'db')
  await press('Replace', dialog()!)
  expect(vi.mocked(api.startServerTransfer).mock.lastCall?.[0]).toMatchObject({ onConflict: 'replace' })
  act(() => setProtected('sftp:db', false))
  await pick('second', 'db.txt')
  await press('Delete', pane('second'))
  expect(button('Delete', dialog()!)!.disabled).toBe(false)
})

it('lists transfers by state and never calls an unchecked copy checked', async () => {
  await show()
  await tell('servers:transfer', transfer())
  await tell('servers:transfer', transfer({ id: 't2', state: 'failed', error: 'permission denied' }))
  const queue = container.querySelector<HTMLElement>('[aria-label="Transfer queue"]')!
  expect(queue.textContent).toContain('Server → Server')
  expect(queue.textContent).toContain('/data')
  expect(queue.textContent).toContain('50%')
  await press('Failed 1', queue)
  expect(queue.querySelectorAll('[role=table] > [role=row]')).toHaveLength(2)
  expect(queue.textContent).toContain('permission denied')

  const done = transfer({ state: 'succeeded' })
  expect(checkOf({ ...done, checkedItems: 2 })?.text).toBe('2 files checked with SHA-256')
  expect(checkOf({ ...done, sizeOnlyItems: 2 })).toMatchObject({ text: 'Only size checked', whole: false })
  expect(checkOf({ ...done, checkedItems: 1, sizeOnlyItems: 1 })?.whole).toBe(false)
  expect(checkOf(transfer({ checkedItems: 1 }))).toBeNull()
  expect(['waiting', 'paused', 'cancelled'].map((state) => filterOf(transfer({ state })))).toEqual(['pending', 'pending', 'failed'])
  expect(direction(transfer({ kind: 'delete' }))).toEqual({ from: 'Server', to: '' })
})

it('asks before the window closes while something runs', async () => {
  await show()
  await tell('transfers:confirm-close', { transfers: 1, edits: 0 })
  expect(dialog()?.textContent).toContain('1 transfer is not finished')
  await press('Cancel', dialog()!)
  expect(vi.mocked(api.closeMainWindow)).not.toHaveBeenCalled()
  await tell('transfers:confirm-close', { transfers: 1, edits: 0 })
  await press('Close window', dialog()!)
  expect(vi.mocked(api.closeMainWindow)).toHaveBeenCalledTimes(1)
})

it('has a button that is blue while the window is open, and opens it again after a restart', async () => {
  await act(async () => root.render(<TooltipProvider><DedicatedFilesButton /></TooltipProvider>))
  let stop = followCenter()
  await act(async () => {})
  const it = button('Dedicated FTP/SFTP')!
  expect(it.className).toContain('text-muted-foreground')
  expect(vi.mocked(centerApi.openWindow)).not.toHaveBeenCalled()
  await tell('transfers:window', true)
  expect(it.className).toContain('text-primary')
  stop()
  stop = followCenter()
  await act(async () => {})
  expect(vi.mocked(centerApi.openWindow)).toHaveBeenCalledTimes(1)
  await tell('transfers:window', false)
  stop()
  stop = followCenter()
  await act(async () => {})
  expect(vi.mocked(centerApi.openWindow)).toHaveBeenCalledTimes(1)
  stop()
})

it('shows the server another window asked for, and leaves the others connected', async () => {
  vi.mocked(centerApi.takeWanted).mockResolvedValueOnce('web')
  await show()
  const places = () => [useCenterStore.getState().sides.first.place, useCenterStore.getState().sides.second.place]
  expect(places()).toEqual(['', 'sftp:web'])
  expect(api.openFileLink).toHaveBeenCalledTimes(1)

  // Already shown on the other side and connected: nothing moves.
  await open('first', 'sftp:db')
  vi.mocked(centerApi.takeWanted).mockResolvedValueOnce('db')
  await tell('transfers:show-server')
  expect(places()).toEqual(['sftp:db', 'sftp:web'])
  await open('first', '')
  vi.mocked(centerApi.takeWanted).mockResolvedValueOnce('db')
  await tell('transfers:show-server')
  expect(places()).toEqual(['', 'sftp:db'])
  vi.mocked(centerApi.takeWanted).mockResolvedValueOnce('removed')
  await tell('transfers:show-server')
  expect(places()).toEqual(['', 'sftp:db'])
  expect(api.openFileLink).toHaveBeenCalledTimes(2)
  expect(api.closeFileLink).not.toHaveBeenCalled()
})
