import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { showsHidden, useServerFiles, type FileEntry, type FileLink, type Transfer } from '@/store/serverFiles'
import { DEFAULT_LAYOUT, restoreLayout, shownColumns, useFileColumns } from '@/store/fileColumns'
import { useFolderPlaces } from '@/store/folderPlaces'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { crumbs, ownerText, ownerTitle, parentPath, placeKind, placeOf, sortEntries } from './fileInfo'
import { savedLogin, saveLogin, standardLogin } from './linkLogin'
import { paneMenu, smartMenu } from './paneActions'
import { ServerTransferView } from './ServerTransferView'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), ui: useUIStore.getState(), columns: useFileColumns.getState() }
const web = model<Server>({ id: 'web', name: 'web', host: '10.0.0.5', port: 2222, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, hidden: name.startsWith('.'), uid: '1000', gid: '27', owner: 'demo', group: 'sudo', ...over,
})
const link = (over: Partial<FileLink> = {}): FileLink => ({
  id: 'sftp:web', serverId: 'web', protocol: 'sftp', host: '10.0.0.5', port: 2222, user: 'me', address: '10.0.0.5', state: 'connected',
  problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, certificate: { fingerprint: '', subject: '', expires: '' },
  try: 0, tries: 0, again: false,
  // The generated type leaves out that Go sends null here.
  failure: null as unknown as FileLink['failure'], notice: '', lastConnected: '', revision: 0, ...over,
})
const transfer = (over: Partial<Transfer> = {}): Transfer => ({
  id: 't1', kind: 'copy', fromName: 'This computer', toName: 'web', state: 'running', counting: false, error: '', problems: [], current: '',
  request: { fromId: '', fromDir: '/home/u', names: ['up.txt'], toId: 'sftp:web', toDir: '/srv', onConflict: '' },
  doneBytes: 512, totalBytes: 1024, doneItems: 0, totalItems: 1, skippedItems: 0, bytesPerSecond: 256, secondsLeft: 2,
  startedAt: '', endedAt: '', ...over,
})

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useServerFiles.setState(initial.files, true)
  useServersStore.setState({ ...initial.servers, servers: [web], loaded: true, filesFor: 'web' }, true)
  useUIStore.setState(initial.ui, true)
  useFileColumns.setState(initial.columns, true)
  void api.listServerFiles
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  vi.mocked(api.listServerFiles).mockImplementation((id) =>
    Promise.resolve(id === '' ? { path: '/home/u', entries: [entry('up.txt')] } : { path: '/srv', entries: [entry('down.txt')] }),
  )
  vi.mocked(api.listApps).mockResolvedValue({ apps: [], defaults: {} })
  vi.mocked(api.openFileLink).mockResolvedValue(link())
  vi.mocked(api.startServerTransfer).mockResolvedValue(transfer())
  vi.mocked(api.closeFileLink).mockResolvedValue(link({ state: 'disconnected' }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const show = () => act(async () => root.render(<TooltipProvider><ServerTransferView serverId="web" /></TooltipProvider>))
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const row = (name: string) => container.querySelector(`[data-name="${name}"]`)!
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('connects over SFTP with what is saved, and copies both ways', async () => {
  await show()
  expect(vi.mocked(api.openFileLink).mock.calls).toEqual([[standardLogin(web, 'sftp'), '']])
  expect(standardLogin(web, 'sftp').port).toBe(2222)
  expect(container.querySelector('[role=status]')?.textContent).toBe('Connected')
  expect(container.textContent).toContain('10.0.0.5:2222')
  expect(button('Upload').hasAttribute('disabled')).toBe(true)
  await click(row('up.txt'))
  await click(button('Upload'))
  expect(vi.mocked(api.startServerTransfer)).toHaveBeenLastCalledWith({ fromId: '', fromDir: '/home/u', names: ['up.txt'], toId: 'sftp:web', toDir: '/srv', onConflict: '' })
  await click(row('down.txt'))
  await click(button('Download'))
  expect(vi.mocked(api.startServerTransfer)).toHaveBeenLastCalledWith({ fromId: 'sftp:web', fromDir: '/srv', names: ['down.txt'], toId: '', toDir: '/home/u', onConflict: '' })

  // Read-only mode is about servers; a download changes none.
  await act(async () => useUIStore.getState().setGlobalReadOnly(true))
  expect([button('Upload').disabled, button('Download').disabled]).toEqual([true, false])

  await act(async () => useServerFiles.setState({ transfers: [] }))
  await click(button('Reconnect'))
  expect(vi.mocked(api.openFileLink)).toHaveBeenCalledTimes(2)
  await click(button('Disconnect'))
  expect(vi.mocked(api.closeFileLink).mock.calls).toEqual([['sftp:web']])
  expect(mocked.disconnectServer?.mock.calls ?? []).toEqual([])
  expect(useServersStore.getState().filesFor).toBeNull()
})

it('refreshes this computer after a download and offers pause and resume', async () => {
  await show()
  vi.mocked(api.listServerFiles).mockClear()
  await act(async () => useServerFiles.getState().applyTransfer(transfer()))
  await click(button('Pause'))
  expect(mocked.pauseServerTransfer.mock.calls).toEqual([['t1']])
  await act(async () => useServerFiles.getState().applyTransfer(transfer({ state: 'paused' })))
  expect(button('Clear finished')).toBeUndefined()
  await click(button('Resume'))
  expect(mocked.retryServerTransfer.mock.calls).toEqual([['t1']])
  vi.mocked(api.listServerFiles).mockClear()
  await act(async () =>
    useServerFiles.getState().applyTransfer(transfer({ state: 'succeeded', request: { ...transfer().request, fromId: 'sftp:web', toId: '' } })),
  )
  expect(vi.mocked(api.listServerFiles).mock.calls).toEqual([['', '/home/u']])
})

it('stays open while another page is, without touching the connection, the folders or a transfer', async () => {
  await show()
  await act(async () => useServerFiles.getState().go('remote', '/srv'))
  await click(row('up.txt'))
  await act(async () => useServerFiles.getState().applyTransfer(transfer()))
  expect([...container.querySelectorAll('header button')].map((b) => b.textContent || b.ariaLabel)).toEqual(['Connection history', 'Reconnect', 'Disconnect'])
  const before = useServerFiles.getState().panes
  const calls = () => Object.values(mocked).reduce((n, fn) => n + fn.mock.calls.length, 0)
  const made = calls()
  await act(async () => useServersStore.getState().setView('groups'))
  await act(async () => useServersStore.getState().setView('all'))
  expect(useServersStore.getState().filesFor).toBe('web')
  expect(useServerFiles.getState().panes).toBe(before)
  expect(calls()).toBe(made)
})

it('gives way to the list or a server that is asked for', () => {
  const { openFiles, setView, select } = useServersStore.getState()
  const open = () => useServersStore.getState().filesFor
  openFiles('web')
  setView('all')
  expect(open()).toBeNull()
  openFiles('web')
  select(null)
  expect(open()).toBe('web')
  select('web')
  expect(open()).toBeNull()
  setView('groups')
  openFiles(null)
  expect(useServersStore.getState().view).toBe('groups')
})

it('ends the connection once and closes the window with Disconnect', async () => {
  useServersStore.setState({ selectedId: 'web' })
  await show()
  await click(row('down.txt'))
  await act(async () => useServerFiles.getState().applyTransfer(transfer()))
  let answer: (link: FileLink) => void = () => {}
  vi.mocked(api.closeFileLink).mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  await click(button('Disconnect'))
  await click(button('Disconnect'))
  expect([button('Disconnect').disabled, button('Reconnect').disabled]).toEqual([true, true])
  await act(async () => answer(link({ state: 'disconnected' })))
  expect(mocked.closeFileLink.mock.calls).toEqual([['sftp:web']])
  const { filesFor, view, selectedId } = useServersStore.getState()
  expect([filesFor, view, selectedId]).toEqual([null, 'all', 'web'])
  const { panes, links, transfers } = useServerFiles.getState()
  expect([panes.remote.serverId, panes.remote.path, panes.remote.selected, panes.local.path]).toEqual([null, '', [], ''])
  expect(links['sftp:web'].state).toBe('disconnected')
  // What was being copied can be resumed later.
  expect(transfers).toHaveLength(1)
})

it('closes with Disconnect when there is no connection, and after an error', async () => {
  const failed = link({ state: 'failed', problem: 'x' })
  vi.mocked(api.openFileLink).mockResolvedValue(failed)
  await show()
  await click(button('Disconnect'))
  expect(mocked.closeFileLink.mock.calls).toEqual([])
  expect(useServersStore.getState().filesFor).toBeNull()

  act(() => root.unmount())
  root = createRoot(container)
  useServersStore.getState().openFiles('web')
  vi.mocked(api.openFileLink).mockResolvedValue(link())
  vi.mocked(api.closeFileLink).mockRejectedValue('gone')
  await show()
  await click(button('Disconnect'))
  expect(useServersStore.getState().filesFor).toBeNull()
})

it('leaves no connection behind when Disconnect comes before the attempt is known', async () => {
  let answer: (link: FileLink) => void = () => {}
  vi.mocked(api.openFileLink).mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  vi.mocked(api.closeFileLink).mockRejectedValueOnce('not connected')
  await show()
  await click(button('Disconnect'))
  expect(useServersStore.getState().filesFor).toBeNull()
  await act(async () => answer(link()))
  expect(mocked.closeFileLink.mock.calls).toEqual([['sftp:web'], ['sftp:web']])
  expect(useServerFiles.getState().panes.remote.serverId).toBeNull()
})

it('shows each state in its color, and signs in once for two clicks', async () => {
  await show()
  const state = () => container.querySelector('[role=status]')!
  expect([state().textContent, state().className.includes('emerald')]).toEqual(['Connected', true])
  let answer: (link: FileLink) => void = () => {}
  vi.mocked(api.openFileLink).mockClear().mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  const reconnect = button('Reconnect')
  await act(async () => {
    reconnect.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    reconnect.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(vi.mocked(api.openFileLink)).toHaveBeenCalledTimes(1)
  const { applyLink } = useServerFiles.getState()
  await act(async () => applyLink(link({ state: 'connecting', again: true, try: 2, tries: 3, revision: 5 })))
  expect([state().textContent, state().className.includes('amber'), button('Reconnect').disabled]).toEqual(['Reconnecting… attempt 2 of 3', true, true])
  // Disconnect gives up on it.
  expect(button('Disconnect').disabled).toBe(false)
  // News that is older than what is shown changes nothing.
  await act(async () => applyLink(link({ state: 'connected', revision: 4 })))
  expect(state().textContent).toContain('Reconnecting')
  await act(async () => answer(link({ state: 'disconnected', revision: 6 })))
  expect([state().textContent, state().className.includes('destructive')]).toEqual(['Disconnected', true])
})

it('explains a failure and goes on from it with Reconnect', async () => {
  const failure = { category: 'refused', detail: 'dial tcp 10.0.0.5:2222: connect: connection refused', at: '2026-01-02T03:04:05Z', attempt: 3 }
  vi.mocked(api.openFileLink).mockResolvedValue(link({ state: 'failed', problem: 'x', failure }))
  await show()
  const panel = () => container.querySelector('[aria-label="Connection diagnostics"]')
  for (const text of ['Connection failed', 'web', '10.0.0.5', '2222', 'me', 'Connection refused', failure.detail, 'Last successful connectionNone recorded', 'Attempts since then3', 'Suggested action']) {
    expect(panel()?.textContent).toContain(text)
  }
  expect(container.querySelector('[role=status]')?.textContent).toBe('Connection failed')
  await act(async () => useServerFiles.getState().applyLink(link({ state: 'failed', failure: { ...failure, category: 'unknown', attempt: 0 } })))
  expect(panel()?.textContent).toContain('Unknown – Further diagnosis required')
  expect(panel()?.textContent).toContain('Connection lost')
  expect(panel()?.textContent).not.toMatch(/disk/i)
  vi.mocked(api.openFileLink).mockResolvedValue(link({ notice: 'disk-full' }))
  await click(button('Reconnect'))
  expect(panel()).toBeNull()
  expect(container.querySelector('header')!.textContent).toContain('Remote disk is full')
})

it('comes back to the open folder, or home when that is closed to it', async () => {
  await show()
  await act(async () => useServerFiles.getState().go('remote', '/srv'))
  vi.mocked(api.listServerFiles).mockClear()
  await click(button('Reconnect'))
  expect(vi.mocked(api.listServerFiles).mock.calls).toEqual([['sftp:web', '/srv']])
  vi.mocked(api.listServerFiles).mockImplementation((_, path) =>
    path === '/srv' ? Promise.reject('permission denied') : Promise.resolve({ path: '/home/me', entries: [entry('mine')] }))
  await click(button('Reconnect'))
  expect(row('mine')).toBeTruthy()
  expect(container.textContent).toContain('/srv: permission denied. This is your home folder instead.')
})

it('lists the connection history', async () => {
  await show()
  const event = { at: '2026-01-02T03:04:05Z', event: 'lost', protocol: 'sftp', account: 'me@10.0.0.5:2222', category: 'reset', detail: 'connection reset by peer', seconds: 3725 }
  vi.mocked(api.fileLinkHistory).mockResolvedValue([event, { ...event, event: 'connected', category: '', detail: '', seconds: 0 }])
  await click(button('Connection history'))
  const text = document.querySelector('[role=dialog]')!.textContent
  for (const part of ['Connection lost', 'Connection reset by peer', 'me@10.0.0.5:2222', 'lasted 1 h 2 min', 'Connected']) expect(text).toContain(part)
})

const listing = (local: FileEntry[], remote: FileEntry[]) =>
  vi.mocked(api.listServerFiles).mockImplementation((id) => Promise.resolve(id === '' ? { path: '/home/u', entries: local } : { path: '/srv', entries: remote }))
const dir = (name: string) => entry(name, { type: 'dir' })
const pane = (side: 'local' | 'remote') => container.querySelector<HTMLElement>(`[data-side=${side}]`)!
const eye = (side: 'local' | 'remote') => pane(side).querySelector<HTMLButtonElement>('button[aria-label$="hidden files"]')!
const shown = (side: 'local' | 'remote') => [...pane(side).querySelectorAll<HTMLElement>('[data-name]')].map((r) => r.dataset.name)
const press = async (target: EventTarget, over: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true, cancelable: true, ...over })
  await act(async () => void target.dispatchEvent(e))
  return e.defaultPrevented
}

it('hides files in each panel on its own, counts them and remembers it', async () => {
  // A system hidden file of Windows has no dot.
  listing([entry('.env'), entry('a'), entry('thumbs.db', { hidden: true })], [entry('.bashrc'), entry('b')])
  await show()
  const listed = vi.mocked(api.listServerFiles).mock.calls.length
  expect([shown('local'), shown('remote')]).toEqual([['a'], ['b']])
  expect(pane('local').textContent).toContain('1 item· 2 hidden')
  expect(pane('remote').textContent).toContain('1 item· 1 hidden')
  expect([eye('local').title, eye('local').ariaLabel, !!eye('local').querySelector('.lucide-eye-off')]).toEqual(['Show hidden files', 'Show hidden files', true])
  // Between the search box and Columns.
  expect(eye('local').previousElementSibling?.querySelector('input')).toBeTruthy()
  expect(eye('local').nextElementSibling?.textContent).toBe('Columns')

  await click(eye('remote'))
  expect([shown('local'), shown('remote')]).toEqual([['a'], ['.bashrc', 'b']])
  expect([eye('remote').title, !!eye('remote').querySelector('.lucide-eye')]).toEqual(['Hide hidden files', true])
  expect(pane('remote').textContent).not.toContain('hidden')
  expect([row('.bashrc').className.includes('opacity'), row('b').className.includes('opacity')]).toEqual([true, false])
  expect(vi.mocked(api.listServerFiles)).toHaveBeenCalledTimes(listed)

  // FTP to the same server follows the same choice; a new start reads it back.
  useServerFiles.getState().showLink('ftp:web')
  expect(showsHidden(useServerFiles.getState(), 'remote')).toBe(true)
  useServerFiles.getState().showLink('sftp:db')
  expect(showsHidden(useServerFiles.getState(), 'remote')).toBe(false)
  vi.resetModules()
  const again = (await import('@/store/serverFiles')).useServerFiles.getState()
  expect(again.showHidden).toEqual(['web'])
})

it('says nothing about hidden files where there are none', async () => {
  await show()
  expect(container.textContent).not.toMatch(/hidden/)
})

it('never leaves a hidden file selected', async () => {
  listing([entry('.env'), entry('a')], [])
  await show()
  await click(eye('local'))
  await click(row('.env'))
  await act(async () => void row('a').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
  expect(useServerFiles.getState().panes.local.selected).toEqual(['.env', 'a'])
  await click(eye('local'))
  expect(useServerFiles.getState().panes.local).toMatchObject({ selected: ['a'], anchor: 'a' })
  await click(button('Upload'))
  expect(vi.mocked(api.startServerTransfer)).toHaveBeenLastCalledWith(expect.objectContaining({ names: ['a'] }))
  await click(eye('local'))
  await click(row('.env'))
  await click(eye('local'))
  expect([button('Upload').disabled, button('Delete').disabled]).toEqual([true, true])
  // Nor does anything else select one.
  useServerFiles.getState().patch('local', { selected: ['.env'] })
  expect(useServerFiles.getState().panes.local.selected).toEqual([])
  await act(async () => void pane('local').querySelector('[role=grid]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true })))
  expect(useServerFiles.getState().panes.local.selected).toEqual(['a'])
})

it('searches what is shown and offers the hidden files when only they match', async () => {
  listing([entry('.env'), entry('env.txt'), entry('.profile')], [entry('.only')])
  await show()
  expect(pane('remote').textContent).toContain('This folder has only hidden files.')
  const search = pane('local').querySelector('input')!
  await type(search, 'env')
  expect(shown('local')).toEqual(['env.txt'])
  await type(search, 'profile')
  expect(pane('local').textContent).toContain('Only hidden files match.')
  await click([...pane('local').querySelectorAll('[role=grid] button')].find((b) => b.textContent === 'Show hidden files')!)
  expect(shown('local')).toEqual(['.profile'])
  await type(search, 'nothing')
  expect(pane('local').textContent).toContain('No files match.')
})

it('keeps the row on top in place, also in a long folder', async () => {
  const dots = Array.from({ length: 150 }, (_, i) => entry(`.h${String(i).padStart(3, '0')}`))
  const plain = Array.from({ length: 150 }, (_, i) => entry(`n${String(i).padStart(3, '0')}`))
  listing([...dots, ...plain], [])
  await show()
  const list = pane('local').querySelector<HTMLElement>('[role=grid]')!
  const scroll = (top: number) => act(async () => {
    list.scrollTop = top
    list.dispatchEvent(new Event('scroll'))
  })
  await scroll(50 * 33 + 7)
  await click(eye('local'))
  expect(list.scrollTop).toBe(200 * 33 + 7)
  // The long list draws only a part, and it is this one.
  expect(row('n050')).toBeTruthy()
  expect(row('.h000')).toBeNull()
  await click(eye('local'))
  expect(list.scrollTop).toBe(50 * 33 + 7)
  await scroll(0)
  await click(eye('local'))
  expect(list.scrollTop).toBe(0)
  // A hidden row on top gives way to the first one that stays.
  await scroll(100 * 33)
  await click(eye('local'))
  expect(list.scrollTop).toBe(0)
})

it('toggles the active panel with Ctrl+H and leaves the key to terminals', async () => {
  useUIStore.setState({ workspace: 'servers' })
  listing([entry('.l')], [entry('.r')])
  await show()
  const state = () => [shown('local').length, shown('remote').length]
  expect(await press(document.body)).toBe(true)
  expect(state()).toEqual([1, 0])
  await act(async () => void pane('remote').querySelector('[role=grid]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(await press(pane('remote').querySelector('[role=grid]')!)).toBe(true)
  expect(state()).toEqual([1, 1])
  expect(await press(document.body, { repeat: true })).toBe(true)
  const terminal = document.body.appendChild(document.createElement('textarea'))
  expect(await press(terminal)).toBe(false)
  terminal.remove()
  expect(await press(document.body, { shiftKey: true })).toBe(false)
  await act(async () => useServersStore.getState().setView('groups'))
  expect(await press(document.body)).toBe(false)
  await act(async () => useServersStore.getState().setView('all'))
  await act(async () => useUIStore.setState({ workspace: 'cluster' }))
  expect(await press(document.body)).toBe(false)
  expect(state()).toEqual([1, 1])
})

it('says how many hidden files come along in a folder before it starts', async () => {
  listing([dir('site'), entry('a')], [dir('logs')])
  await show()
  const dialog = () => document.querySelector('[role=dialog]')
  vi.mocked(api.countHiddenServerFiles).mockResolvedValue({ count: 4, items: 9, bytes: 1, complete: true })
  await click(row('site'))
  await click(button('Upload'))
  expect(vi.mocked(api.countHiddenServerFiles).mock.calls).toEqual([['', '/home/u', ['site']]])
  expect(dialog()?.textContent).toContain('Upload with 4 hidden items?')
  expect(dialog()?.textContent).toContain('site contains 4 hidden items')
  expect(vi.mocked(api.startServerTransfer)).not.toHaveBeenCalled()
  await click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!)
  expect([dialog(), vi.mocked(api.startServerTransfer).mock.calls.length]).toEqual([null, 0])
  await click(button('Upload'))
  await click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Upload')!)
  expect(vi.mocked(api.startServerTransfer)).toHaveBeenCalledTimes(1)

  vi.mocked(api.countHiddenServerFiles).mockResolvedValue({ count: 9, items: 9, bytes: 1, complete: false })
  await click(row('logs'))
  await click(button('Download'))
  expect(dialog()?.textContent).toContain('Download with at least 9 hidden items?')
  await click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!)
  // Nothing to say: it just starts. Single files are not looked into.
  vi.mocked(api.countHiddenServerFiles).mockResolvedValue({ count: 0, items: 1, bytes: 0, complete: true })
  await click(button('Download'))
  expect([dialog(), vi.mocked(api.startServerTransfer).mock.calls.length]).toEqual([null, 2])
  const counted = vi.mocked(api.countHiddenServerFiles).mock.calls.length
  await click(row('a'))
  await click(button('Upload'))
  expect(vi.mocked(api.startServerTransfer)).toHaveBeenCalledTimes(3)
  expect(vi.mocked(api.countHiddenServerFiles)).toHaveBeenCalledTimes(counted)
})

it('comes back to the folder each server was left in', async () => {
  const { showLink, go } = useServerFiles.getState()
  showLink('sftp:one')
  await go('remote', '/srv')
  showLink('sftp:two')
  expect(useServerFiles.getState().panes.remote).toMatchObject({ serverId: 'sftp:two', path: '', entries: [] })
  showLink('sftp:one')
  expect(useServerFiles.getState().panes.remote).toMatchObject({ serverId: 'sftp:one', path: '/srv', loaded: true, loading: false })
})

it('asks about a host key and a certificate, and never saves a password', async () => {
  vi.mocked(api.openFileLink).mockResolvedValue(link({ state: 'hostkey', hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:abc' }, problem: 'First connection' }))
  await show()
  expect(container.textContent).toContain('SHA256:abc')
  await click(button('Trust and connect'))
  expect(mocked.trustFileLinkHostKey.mock.calls).toEqual([['sftp:web', 'SHA256:abc']])
  expect(vi.mocked(api.openFileLink)).toHaveBeenCalledTimes(2)
  act(() => root.unmount())

  saveLogin({ ...standardLogin(web, 'ftps'), user: 'ftpuser' }, web)
  root = createRoot(container)
  vi.mocked(api.openFileLink).mockClear()
  const certificate = { fingerprint: 'SHA256:cert', subject: 'CN=ftp', expires: '2027-01-01T00:00:00Z' }
  vi.mocked(api.openFileLink).mockResolvedValue(link({ id: 'ftp:web', protocol: 'ftps', state: 'certificate', certificate }))
  await show()
  // FTP has a password of its own, so nothing is tried before it is typed.
  expect(vi.mocked(api.openFileLink)).not.toHaveBeenCalled()
  await type(container.querySelector<HTMLInputElement>('input[type=password]')!, 'f7p')
  await click(button('Connect'))
  await act(async () => container.querySelector('form')!.requestSubmit())
  expect(vi.mocked(api.openFileLink).mock.calls[0]).toEqual([expect.objectContaining({ protocol: 'ftps', user: 'ftpuser', port: 21 }), 'f7p'])
  vi.mocked(api.openFileLink).mockResolvedValue(link({ id: 'ftp:web', protocol: 'ftps', port: 21 }))
  await click(button('Trust and connect'))
  expect(vi.mocked(api.openFileLink)).toHaveBeenLastCalledWith(expect.objectContaining({ certificate: 'SHA256:cert' }), '')
  expect(container.querySelector('[role=status]')?.textContent).toBe('Connected')
  expect(JSON.stringify(localStorage)).not.toContain('f7p')
  expect(savedLogin(web)).toMatchObject({ protocol: 'ftps', user: 'ftpuser', certificate: 'SHA256:cert' })
})

it('offers in each place only what works there', () => {
  const commands = (kind: Parameters<typeof paneMenu>[3]) =>
    paneMenu([entry('a')], 'x', false, kind).map((i) => (i === '-' ? '-' : 'command' in i ? i.command : i.label))
  expect(commands('local')).toEqual(['open', 'Open with', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder', 'permissions', '-', 'compress', 'Copy Path', '-', 'newFile', 'copyTo'])
  expect(commands('ftp')).toEqual(['open', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder', '-', 'Copy Path', '-', 'copyTo', 'uploadFiles', 'uploadFolders'])
  expect(commands('sftp')).toContain('permissions')
  expect([placeKind(''), placeKind(null), placeKind('ftp:web'), placeKind('web')]).toEqual(['local', 'server', 'ftp', 'server'])
  expect([placeOf([web], '')?.name, placeOf([web], 'sftp:web')?.name, placeOf([web], 'sftp:gone')]).toEqual(['This computer', 'web', undefined])
  expect([parentPath('C:/a/b'), parentPath('C:/a'), parentPath('C:/')]).toEqual(['C:/a', 'C:/', 'C:/'])
  expect(crumbs('C:/a').map((c) => c.path)).toEqual(['C:/', 'C:/a'])
})

const heads = (side: 'local' | 'remote') => [...pane(side).querySelectorAll('[role=columnheader]')].map((h) => h.getAttribute('data-tab'))
const inPane = (side: 'local' | 'remote', label: string) =>
  [...pane(side).querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!
const checkbox = (label: string) => [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.querySelector('input')!
const ALL = ['name', 'owner', 'modified', 'size', 'type', 'permissions']

it('chooses the columns of each panel on its own', async () => {
  await show()
  expect([heads('local'), heads('remote')]).toEqual([ALL, ALL])
  await click(inPane('remote', 'Columns'))
  expect(document.body.textContent).toContain('Columns for web')
  expect(checkbox('Name').disabled).toBe(true)
  await click(button('Compact'))
  expect([heads('local'), heads('remote')]).toEqual([ALL, ['name', 'owner', 'size', 'type']])
  await click(checkbox('Permissions'))
  await click(checkbox('Owner/Group'))
  expect(button('Custom').getAttribute('aria-pressed')).toBe('true')
  expect(heads('remote')).toEqual(['name', 'size', 'type', 'permissions'])
  await click(button('Default'))
  expect(heads('remote')).toEqual(ALL)
  // A preset does not lose the user's own choice.
  await click(button('Custom'))
  expect(heads('remote')).toEqual(['name', 'size', 'type', 'permissions'])
  await click(button('Reset to default layout'))
  expect([heads('local'), heads('remote')]).toEqual([ALL, ALL])
  expect(useFileColumns.getState().remote).toEqual(DEFAULT_LAYOUT)
})

it('shows and sorts by owner and group', async () => {
  await show()
  const cell = [...row('down.txt').querySelectorAll('[role=gridcell]')][1]
  expect(cell.textContent).toBe('demo : sudo')
  expect(cell.getAttribute('title')).toBe('Owner: demo (UID 1000)\nGroup: sudo (GID 27)')
  const nameless = entry('x', { uid: '1001', gid: '1002', owner: '', group: '' })
  expect([ownerText(nameless), ownerTitle(nameless)]).toEqual(['1001 : 1002', 'Owner: no name (UID 1001)\nGroup: no name (GID 1002)'])
  expect(ownerText(entry('x', { uid: '', gid: '', owner: '', group: '' }))).toBe('–')
  const list = [entry('b.sh', { owner: 'www', perm: 0o755 }), entry('a.json', { owner: 'root', perm: 0o600 }), entry('d', { type: 'dir', owner: 'z' })]
  const by = (key: 'owner' | 'type' | 'permissions', desc = false) => sortEntries(list, { key, desc }).map((e) => e.name)
  expect([by('owner'), by('owner', true), by('type'), by('permissions', true)]).toEqual([
    ['d', 'a.json', 'b.sh'], ['d', 'b.sh', 'a.json'], ['d', 'a.json', 'b.sh'], ['d', 'b.sh', 'a.json'],
  ])
  await click(inPane('remote', 'Owner/Group'))
  expect(useFileColumns.getState().remote.sort).toEqual({ key: 'owner', desc: false })
  expect(useFileColumns.getState().local.sort.key).toBe('name')
  await click(inPane('remote', 'Owner/Group'))
  expect(pane('remote').querySelector('[aria-sort]')?.getAttribute('aria-sort')).toBe('descending')
  // A hidden column no longer decides the order.
  await act(async () => useFileColumns.getState().toggle('remote', 'owner'))
  expect(pane('remote').querySelector('[aria-sort]')?.getAttribute('data-tab')).toBe('name')
})

it('moves and resizes columns with the keyboard, and remembers it', async () => {
  await show()
  const key = (el: Element, init: KeyboardEventInit) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  await key(inPane('local', 'Size'), { key: 'ArrowLeft', altKey: true })
  expect([heads('local'), heads('remote')]).toEqual([['name', 'owner', 'size', 'modified', 'type', 'permissions'], ALL])
  await key(pane('local').querySelector('[aria-label="Resize Name"]')!, { key: 'ArrowLeft' })
  expect(useFileColumns.getState().local.widths.name).toBe(128)
  const saved = () => JSON.parse(localStorage.getItem('klustr.files.columns')!).state
  expect(saved().local).toMatchObject({ order: ['name', 'owner', 'size', 'modified', 'type', 'permissions'], widths: { name: 128 } })
  expect(saved().remote).toEqual(DEFAULT_LAYOUT)
  await act(async () => useFileColumns.persist.rehydrate())
  expect(heads('local')[2]).toBe('size')
  await act(async () => useFileColumns.getState().setRemember('local', false))
  expect(heads('local')[2]).toBe('size')
  expect(saved().local).toEqual({ ...DEFAULT_LAYOUT, remember: false })
})

it('puts a moved column among the shown ones and repairs what was saved', () => {
  const { setPreset, move } = useFileColumns.getState()
  setPreset('local', 'compact')
  move('local', 'type', 1)
  expect(shownColumns(useFileColumns.getState().local)).toEqual(['name', 'type', 'owner', 'size'])
  move('local', 'name', 3)
  expect(shownColumns(useFileColumns.getState().local)).toEqual(['type', 'owner', 'size', 'name'])
  setPreset('local', 'default')
  expect(shownColumns(useFileColumns.getState().local)).toHaveLength(6)
  expect(restoreLayout(null)).toEqual(DEFAULT_LAYOUT)
  expect(restoreLayout({ preset: 'x', order: ['size', 'gone', 'size'], widths: { name: 5, gone: 9, size: 'a' }, sort: { key: 'gone' }, custom: 3 })).toEqual({
    ...DEFAULT_LAYOUT, order: ['size', 'name', 'owner', 'modified', 'type', 'permissions'], widths: { name: 128 },
  })
})

it('makes a new file on this computer', async () => {
  await show()
  await click(inPane('local', 'New File'))
  await type(document.querySelector<HTMLInputElement>('[role=dialog] input')!, '.env')
  await click(button('Create'))
  expect(vi.mocked(api.createServerFile)).toHaveBeenCalledWith('', '/home/u', '.env')
})

const smart = (selected: FileEntry[], kind: 'local' | 'sftp' | 'ftp', target: string | null = 'x', readOnly = false) => {
  const { entries, notes } = smartMenu(selected, target, readOnly, kind, [])
  const name = (e: (typeof entries)[number]) => (e === '-' ? '-' : 'command' in e ? e.command : e.label)
  return { all: entries.map(name), off: entries.filter((e) => e !== '-' && e.disabled).map(name), notes }
}

it('offers on a right click only what fits the selection', () => {
  expect(smart([entry('a')], 'local')).toEqual({
    all: ['open', 'Open with', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder', 'permissions', '-', 'compress', 'Copy Path', '-', 'newFile', 'copyTo'],
    off: [], notes: [],
  })
  expect(smart([entry('a.zip')], 'sftp').all).toEqual([
    'open', 'Open with', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder', 'permissions', '-', 'compress', 'extract', 'Copy Path', '-',
    'newFile', 'copyTo', 'uploadFiles', 'uploadFolders',
  ])
  expect(smart([dir('d')], 'sftp').all).not.toContain('Open with')
  expect(smart([entry('a'), dir('d')], 'sftp').all).toEqual(['copy', 'delete', '-', 'refresh', 'permissions', '-', 'compress', 'Copy Path', '-', 'copyTo'])
  expect(smart([], 'sftp').all).toEqual(['refresh', 'newFolder', '-', 'newFile', 'uploadFiles', 'uploadFolders'])
  expect(smart([], 'local').all).toEqual(['refresh', 'newFolder', '-', 'newFile'])
  expect(smart([], 'ftp').all).toEqual(['refresh', 'newFolder', '-', 'uploadFiles', 'uploadFolders'])
  // What is only not possible now stays, with the reason.
  expect(smart([entry('a')], 'local', null)).toMatchObject({ off: ['copy', 'copyTo'], notes: ['The other panel is not connected'] })
  const locked = smart([entry('a')], 'sftp', 'x', true)
  expect(locked.notes).toEqual(['Read-only mode is on'])
  expect(locked.off).toContain('delete')
  expect(locked.off).not.toContain('copyTo')
})

const context = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await new Promise((done) => requestAnimationFrame(done))
  })
  return [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
}
const modal = () => document.querySelector<HTMLElement>('[role=dialog]')
const answer = (label: string) => click([...modal()!.querySelectorAll('button')].find((b) => b.textContent === label)!)
const copyTo = async (side: 'local' | 'remote', name: string) => {
  const items = await context(pane(side).querySelector(`[data-name="${name}"]`)!)
  await click(items.find((i) => i.textContent === 'Copy to target directory…')!)
}

it('shows what goes where before a copy, and takes another name', async () => {
  listing([entry('a.txt', { size: 2048 }), entry('b.txt')], [entry('a.txt'), dir('www')])
  await show()
  vi.mocked(api.freeServerSpace).mockResolvedValue(1024)
  await copyTo('local', 'a.txt')
  const text = modal()!.textContent!
  for (const part of ['Copy a.txt', 'From This computer to web', '/home/u', '2.0 KiB', '1.0 KiB', 'a.txt already exists there', 'not enough free space']) expect(text).toContain(part)
  expect(vi.mocked(api.freeServerSpace).mock.calls).toEqual([['sftp:web', '/srv']])
  expect(vi.mocked(api.startServerTransfer)).not.toHaveBeenCalled()
  const name = [...modal()!.querySelectorAll('input')].at(-1)!
  await type(name, 'x/y')
  expect([...modal()!.querySelectorAll('button')].find((b) => b.textContent === 'Copy')!.disabled).toBe(true)
  await type(name, 'new.txt')
  expect(modal()!.textContent).not.toContain('already exists')
  await answer('Copy')
  expect(vi.mocked(api.startServerTransfer).mock.calls).toEqual([
    [{ fromId: '', fromDir: '/home/u', names: ['a.txt'], toId: 'sftp:web', toDir: '/srv', onConflict: '', as: { 'a.txt': 'new.txt' } }],
  ])
  expect(modal()).toBeNull()
})

it('copies several items at once, and can keep both on a conflict', async () => {
  listing([entry('up.txt')], [entry('a'), entry('b'), dir('logs')])
  await show()
  vi.mocked(api.freeServerSpace).mockResolvedValue(-1)
  vi.mocked(api.countHiddenServerFiles).mockResolvedValue({ count: 2, items: 12, bytes: 3072, complete: true })
  await click(row('a'))
  await act(async () => void row('logs').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
  // A right click on a selected item keeps the others.
  await copyTo('remote', 'a')
  expect(useServerFiles.getState().panes.remote.selected).toEqual(['a', 'logs'])
  const text = modal()!.textContent!
  for (const part of ['Copy 2 items', 'logs/', '3.0 KiB, 12 items (2 hidden)', 'This computer', 'Not known']) expect(text).toContain(part)
  vi.mocked(api.checkServerTransfer).mockResolvedValue(['a'])
  await answer('Copy')
  expect(vi.mocked(api.startServerTransfer)).not.toHaveBeenCalled()
  expect(modal()!.textContent).toContain('a already exists')
  await answer('Rename')
  expect(vi.mocked(api.startServerTransfer).mock.calls).toEqual([
    [{ fromId: 'sftp:web', fromDir: '/srv', names: ['logs', 'a'], toId: '', toDir: '/home/u', onConflict: 'rename' }],
  ])
})

it('follows each picked item of a transfer', async () => {
  await show()
  const part = (name: string, over = {}) => ({ name, doneBytes: 0, totalBytes: 1024, doneItems: 0, totalItems: 1, skippedItems: 0, error: '', ...over })
  const request = { ...transfer().request, names: ['a', 'b', 'c', 'd'], as: { a: 'a-2' } }
  await act(async () => useServerFiles.getState().applyTransfer(transfer({
    request,
    parts: [part('a', { doneBytes: 1024, doneItems: 1 }), part('b', { doneBytes: 512 }), part('c'), part('d', { error: 'permission denied' })],
  })))
  expect(container.querySelector('ul[aria-label=Items]')).toBeNull()
  await click(button('Items of 4 items: This computer to web'))
  const rows = [...container.querySelectorAll('ul[aria-label=Items] li')].map((l) => l.textContent)
  expect(rows).toEqual(['a as a-21.0 KiB of 1.0 KiBDone', 'b512 B of 1.0 KiB50%', 'c0 B of 1.0 KiBWaiting', 'dpermission denied0 B of 1.0 KiBFailed'])
})

it('has no favourite and recent folders in either panel', async () => {
  await show()
  for (const side of ['local', 'remote'] as const) {
    expect(inPane(side, 'Refresh')).toBeTruthy()
    expect(inPane(side, 'Edit path')).toBeTruthy()
    expect(pane(side).querySelector('.lucide-star, [title*="avourite"]')).toBeNull()
  }
  useFolderPlaces.setState({ byPlace: {} })
  vi.mocked(api.listServerFiles).mockImplementation((_, path) => Promise.resolve({ path, entries: [] }))
  await act(async () => useServerFiles.getState().go('local', '/home/u/docs'))
  expect(useServerFiles.getState().panes.local.path).toBe('/home/u/docs')
  expect(useFolderPlaces.getState().byPlace).toEqual({})
})
