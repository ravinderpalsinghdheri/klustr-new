import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { useServerFiles, type FileEntry, type Transfer } from '@/store/serverFiles'
import { useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { crumbs, fileLook, filterEntries, formatLeft, isSystemPath, joinPath, nameProblem, parentPath, sortEntries } from './fileInfo'
import { FilesView } from './FilesView'
import { pathsOf, relativePath } from './copyPath'
import { ClipboardSetText } from '@/lib/runtime'
import { actionsMenu, paneMenu } from './paneActions'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})
const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
vi.mock('@/lib/runtime', () => ({
  ClipboardSetText: vi.fn().mockResolvedValue(undefined),
  EventsOn: (name: string, fn: (...args: unknown[]) => void) => {
    listeners.set(name, fn)
    return () => listeners.delete(name)
  },
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
Element.prototype.scrollIntoView = vi.fn()
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), ui: useUIStore.getState() }

const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, hidden: name.startsWith('.'), uid: '1000', gid: '27', owner: 'demo', group: 'sudo', ...over,
})
const dir = (name: string) => entry(name, { type: 'dir', mode: 'drwxr-xr-x', perm: 0o755 })
const server = (id: string) =>
  model<Server>({ id, name: id, host: id, port: 22, user: 'me', auth: 'agent', keyPath: '', role: '', tags: [] })
const status = (state: string, over: Partial<ServerStatus> = {}) =>
  model<ServerStatus>({ state, problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, disks: [], failed: [], services: [], ...over })
const transfer = (over: Partial<Transfer> = {}): Transfer => ({
  id: 't1', kind: 'copy', fromName: 'web', toName: 'db', state: 'running', counting: false, error: '', problems: [], current: '',
  request: { fromId: 'web', fromDir: '/a', names: ['f'], toId: 'db', toDir: '/b', onConflict: '' },
  doneBytes: 512, totalBytes: 1024, doneItems: 0, totalItems: 1, skippedItems: 0, bytesPerSecond: 256, secondsLeft: 2,
  startedAt: '', endedAt: '', ...over,
})

const DISK: Record<string, FileEntry[]> = {
  '/home/me': [entry('b.txt', { size: 5 }), dir('src'), entry('a10.log'), entry('a9.log'), entry('pic.png')],
  '/home/me/src': [entry('main.go')],
  '/home': [dir('me')],
}

const ACCESS = {
  items: [{ name: 'b.txt', owner: 'root', group: 'root', uid: '0', gid: '0', mode: '644' }],
  user: 'me', root: false, canElevate: true, problem: '',
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  useServerFiles.setState(initial.files, true)
  useServersStore.setState(initial.servers, true)
  useUIStore.setState(initial.ui, true)
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  mocked.serverFileAccess ??= vi.fn()
  mocked.serverFileAccess.mockResolvedValue(ACCESS)
  mocked.resolveServerAccount ??= vi.fn()
  mocked.resolveServerAccount.mockImplementation(async (_, text: string) => {
    const [name, id] = Object.entries({ app: '1000', web: '33' }).find((a) => a.includes(text)) ?? ['', '']
    return { name, id, problem: id ? '' : `there is no user ${text}` }
  })
  mocked.listServerFiles ??= vi.fn()
  vi.mocked(api.listServerFiles).mockImplementation((_, path) => {
    const at = path || '/home/me'
    return DISK[at] ? Promise.resolve({ path: at, entries: DISK[at] }) : Promise.reject('permission denied')
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = (node: ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>))
const show = async () => {
  useServersStore.setState({ servers: [server('web'), server('db')], loaded: true, status: { web: status('online'), db: status('online') } })
  useServerFiles.getState().setServer('left', 'web')
  useServerFiles.getState().setServer('right', 'db')
  await render(<FilesView />)
}
const panel = (side: 'Left' | 'Right') => container.querySelector<HTMLElement>(`[aria-label="${side} panel"]`)!
const names = (side: 'Left' | 'Right') => [...panel(side).querySelectorAll<HTMLElement>('[data-name]')].map((r) => r.dataset.name)
const row = (side: 'Left' | 'Right', name: string) => panel(side).querySelector<HTMLElement>(`[data-name="${name}"]`)!
const labelled = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!
const click = (el: Element, init: MouseEventInit = {}) =>
  act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })))
const twice = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
const key = (side: 'Left' | 'Right', k: string, init: KeyboardEventInit = {}) =>
  act(async () => void panel(side).querySelector('[role=grid]')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const type = (value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>('[role=dialog] input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const menu = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await new Promise((r) => requestAnimationFrame(r))
  })
  return [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
}

it('works out paths, names, types and order', () => {
  expect([joinPath('/', 'a'), joinPath('/a', 'b'), parentPath('/a/b'), parentPath('/a')]).toEqual(['/a', '/a/b', '/a', '/'])
  expect(crumbs('/a/b').map((c) => c.path)).toEqual(['/', '/a', '/a/b'])
  expect(nameProblem('x/y', [])).toBeTruthy()
  expect(nameProblem('x', ['x'])).toBeTruthy()
  expect(nameProblem('x', [])).toBeNull()
  expect([dir('d'), entry('a.yml'), entry('a.TAR'), entry('Makefile'), entry('.bashrc')].map((e) => fileLook(e).type)).toEqual([
    'Folder', 'YAML', 'Archive', 'File', 'File',
  ])
  const list = [entry('b', { size: 9 }), entry('a', { size: 1 }), dir('z')]
  expect(sortEntries(list, { key: 'size', desc: true }).map((e) => e.name)).toEqual(['z', 'b', 'a'])
  expect(filterEntries(list, ' B ').map((e) => e.name)).toEqual(['b'])
  expect([formatLeft(-1), formatLeft(5), formatLeft(120), formatLeft(7500)]).toEqual(['', '5 s left', '2 min left', '2 h 5 min left'])
  expect([isSystemPath('/etc/nginx'), isSystemPath('/'), isSystemPath('/home/me')]).toEqual([true, true, false])
})

it('browses both panels on their own', async () => {
  await show()
  expect(names('Left')).toEqual(['src', 'a9.log', 'a10.log', 'b.txt', 'pic.png'])
  expect(names('Right')).toEqual(names('Left'))
  await twice(row('Left', 'src'))
  expect(names('Left')).toEqual(['main.go'])
  expect(names('Right')).toHaveLength(5)
  await click(labelled(panel('Left'), 'Back'))
  expect(names('Left')).toHaveLength(5)
  await click(labelled(panel('Left'), 'Forward'))
  expect(names('Left')).toEqual(['main.go'])
  // The breadcrumb and the parent button.
  await click(labelled(panel('Left').querySelector('nav')!, 'home'))
  expect(names('Left')).toEqual(['me'])
  // A folder that refuses keeps the user where they were.
  await click(labelled(panel('Left'), 'Parent folder'))
  expect(names('Left')).toEqual(['me'])
  expect(panel('Left').querySelector('[role=alert]')!.textContent).toContain('/: permission denied')
})

it('lists files only while the server is connected', async () => {
  await show()
  const calls = () => vi.mocked(api.listServerFiles).mock.calls.length
  const before = calls()
  await act(async () => useServersStore.setState((s) => ({ status: { ...s.status, web: status('offline', { problem: 'no route' }) } })))
  expect(names('Left')).toEqual([])
  expect(panel('Left').textContent).toContain('no route')
  expect(names('Right')).toHaveLength(5)
  expect(calls()).toBe(before)
  await act(async () => useServersStore.setState((s) => ({ status: { ...s.status, web: status('online') } })))
  expect(calls()).toBe(before + 1)
  expect(names('Left')).toHaveLength(5)
})

it('selects with the mouse and the keyboard', async () => {
  await show()
  const chosen = () => useServerFiles.getState().panes.left.selected
  await click(row('Left', 'a9.log'))
  await click(row('Left', 'b.txt'), { shiftKey: true })
  expect(chosen()).toEqual(['a9.log', 'a10.log', 'b.txt'])
  await click(row('Left', 'a10.log'), { ctrlKey: true })
  expect(chosen()).toEqual(['a9.log', 'b.txt'])
  await key('Left', 'a', { ctrlKey: true })
  expect(chosen()).toHaveLength(5)
  await click(row('Left', 'src'))
  await key('Left', 'ArrowDown')
  expect(chosen()).toEqual(['a9.log'])
  await click(row('Left', 'src'))
  await key('Left', 'Enter')
  expect(names('Left')).toEqual(['main.go'])
  await key('Left', 'Backspace')
  expect(names('Left')).toHaveLength(5)
})

it('offers the menu in the agreed order and respects read-only', async () => {
  await show()
  const items = await menu(row('Left', 'b.txt'))
  expect(items.slice(0, 8).map((i) => i.textContent?.replace(/(Enter|F2|Del|F5)$/, ''))).toEqual([
    'Open', 'Open with', 'Copy to target directory', 'Rename', 'Delete', 'Refresh', 'New Folder', 'Edit Permissions',
  ])
  expect(useServerFiles.getState().panes.left.selected).toEqual(['b.txt'])
  const enabled = paneMenu([entry('f')], 'db', true).flatMap((i) => (i !== '-' && 'command' in i && !i.disabled ? [i.command] : []))
  expect(enabled).toEqual(['open', 'refresh', 'download'])
  const noTarget = paneMenu([entry('f')], null, false).find((i) => i !== '-' && 'command' in i && i.command === 'copy')
  expect(noTarget).toMatchObject({ disabled: true })
})

it('copies to the other panel and asks before replacing', async () => {
  await show()
  mocked.checkServerTransfer.mockResolvedValue(['b.txt'])
  mocked.startServerTransfer.mockResolvedValue(transfer())
  await click((await menu(row('Left', 'b.txt')))[2])
  const request = { fromId: 'web', fromDir: '/home/me', names: ['b.txt'], toId: 'db', toDir: '/home/me', onConflict: '' }
  expect(api.checkServerTransfer).toHaveBeenCalledWith(request)
  expect(api.startServerTransfer).not.toHaveBeenCalled()
  await click(labelled(document, 'Replace'))
  expect(api.startServerTransfer).toHaveBeenCalledWith({ ...request, onConflict: 'replace' })
  expect(container.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('50')
  expect(container.textContent).toContain('512 B of 1.0 KiB · 256 B/s · 2 s left')
})

it('copies what is dragged to the other panel, not within one', async () => {
  await show()
  mocked.startServerTransfer.mockResolvedValue(transfer())
  const types: string[] = []
  const send = (el: Element, name: string) =>
    act(async () => void el.dispatchEvent(Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
      dataTransfer: { types, setData: (t: string) => types.push(t) },
    })))
  await send(row('Left', 'src'), 'dragstart')
  await send(row('Left', 'b.txt'), 'drop')
  expect(api.checkServerTransfer).not.toHaveBeenCalled()
  await send(row('Right', 'src'), 'drop')
  expect(api.startServerTransfer).toHaveBeenCalledWith(expect.objectContaining({ fromId: 'web', names: ['src'], toId: 'db' }))
})

it('uploads what is dropped from the desktop', async () => {
  await show()
  mocked.startServerTransfer.mockResolvedValue(transfer())
  const drop = () => act(async () => listeners.get('servers:files-dropped')!('server-files-right', [{ dir: '/local', names: ['x'] }]))
  await act(async () => useUIStore.setState({ globalReadOnly: true }))
  await drop()
  expect(api.checkServerTransfer).not.toHaveBeenCalled()
  await act(async () => useUIStore.setState({ globalReadOnly: false }))
  await drop()
  expect(api.startServerTransfer).toHaveBeenCalledWith({ fromId: '', fromDir: '/local', names: ['x'], toId: 'db', toDir: '/home/me', onConflict: '' })
})

it('deletes only after confirming, with the name typed in a system folder', async () => {
  DISK['/etc'] = [entry('hosts')]
  await show()
  mocked.deleteServerFiles.mockResolvedValue(transfer({ kind: 'delete' }))
  await click(row('Left', 'b.txt'))
  await key('Left', 'Delete')
  expect(api.deleteServerFiles).not.toHaveBeenCalled()
  await click(labelled(document.querySelector('[role=dialog]')!, 'Delete'))
  expect(api.deleteServerFiles).toHaveBeenCalledWith('web', '/home/me', ['b.txt'])
  await act(async () => useServerFiles.getState().go('left', '/etc'))
  await click(row('Left', 'hosts'))
  await key('Left', 'Delete')
  const confirm = () => labelled(document.querySelector('[role=dialog]')!, 'Delete') as HTMLButtonElement
  expect(confirm().disabled).toBe(true)
  await type('web')
  expect(confirm().disabled).toBe(false)
})

it('renames, creates and changes permissions', async () => {
  await show()
  await click(row('Left', 'b.txt'))
  await key('Left', 'F2')
  await type('c.txt')
  await click(labelled(document, 'Rename'))
  expect(api.renameServerFile).toHaveBeenCalledWith('web', '/home/me', 'b.txt', 'c.txt')
  await click((await menu(row('Left', 'b.txt')))[6])
  await type('src')
  expect((labelled(document, 'Create') as HTMLButtonElement).disabled).toBe(true)
  await type('new')
  await click(labelled(document, 'Create'))
  expect(api.createServerFolder).toHaveBeenCalledWith('web', '/home/me', 'new')
  await click((await menu(row('Left', 'b.txt')))[7])
  await click(document.querySelector('[aria-label="Owner execute"]')!)
  await click(labelled(document, 'Apply'))
  expect(api.changeServerFileAccess).toHaveBeenCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, mode: '744' }, '')
})

const LEAVE = { mode: '', owner: '', group: '', numeric: false, recursive: false, scope: '', admin: false }
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!
const button = (label: string) => labelled(document, label) as HTMLButtonElement
const item = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find((e) => e.textContent?.trim().startsWith(name))!
const fill = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const field = (label: string) => [...dialog().querySelectorAll('label')].find((l) => l.textContent?.includes(label))!.querySelector('input')!
const account = async (what: string, value: string) => {
  await fill(field(what), value)
  await act(() => new Promise((r) => setTimeout(r, 400)))
}
const permissions = async (name: string) => {
  await click(row('Left', name))
  await menu(row('Left', name))
  await click(item('Edit Permissions'))
}

it('changes only what was asked for, and previews it', async () => {
  await show()
  await permissions('b.txt')
  expect(button('Apply').disabled).toBe(true)
  expect(dialog().textContent).toContain('Current ownerrootCurrent grouprootUID0GID0Permissions644')
  await fill(field('New owner'), 'app')
  expect(button('Apply').disabled).toBe(true)
  await account('New owner', 'app')
  expect(dialog().textContent).toContain('/home/me/b.txt')
  expect(dialog().textContent).toContain('root (UID 0) → app (UID 1000)')
  expect(dialog().textContent).toContain('SudoDisabled')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, owner: 'app' }, '')

  await permissions('b.txt')
  await account('New group', 'web')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, group: 'web' }, '')

  await permissions('b.txt')
  await account('New owner', 'app')
  await account('New group', 'web')
  await click(button('750'))
  expect(document.querySelector<HTMLInputElement>('[aria-label="Group write"]')!.checked).toBe(false)
  expect(document.querySelector<HTMLInputElement>('[aria-label="Group execute"]')!.checked).toBe(true)
  mocked.changeServerFileAccess.mockRejectedValueOnce('Operation not permitted')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, mode: '750', owner: 'app', group: 'web' }, '')
  expect(dialog().querySelector('[role=alert]')!.textContent).toBe('Operation not permitted')
}, 15_000)

const SUDO = 'Use sudo privileges'
it('asks for the sudo password only when sudo does, and forgets it', async () => {
  await show()
  mocked.checkServerSudo.mockResolvedValue({ state: 'password', problem: '' })
  await permissions('b.txt')
  await click(button('755'))
  expect(api.checkServerSudo).not.toHaveBeenCalled()
  await click(field(SUDO))
  expect(api.checkServerSudo).toHaveBeenCalledWith('web')
  expect(button('Apply').disabled).toBe(true)
  await fill(field('for sudo'), 'pw')
  mocked.changeServerFileAccess.mockRejectedValueOnce('sudo did not accept this password')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, mode: '755', admin: true }, 'pw')
  expect(dialog().querySelector('[role=alert]')!.textContent).toContain('did not accept')
  expect(field('for sudo').value).toBe('')
  await fill(field('for sudo'), 'pw2')
  await click(field(SUDO))
  await click(field(SUDO))
  expect(field('for sudo').value).toBe('')
  await click(field(SUDO))
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, mode: '755' }, '')
})

it('applies recursively with sudo, and never without it when sudo is refused', async () => {
  await show()
  mocked.countServerTree.mockResolvedValue({ files: 1, folders: 1, links: 0, complete: true })
  mocked.checkServerSudo.mockResolvedValue({ state: 'denied', problem: 'this user is not allowed to use sudo on this server' })
  await permissions('src')
  await click(button('750'))
  await click(field('Apply recursively'))
  await click(field(SUDO))
  expect(dialog().textContent).toContain('not allowed to use sudo')
  expect(button('Review').disabled).toBe(true)
  await click(field(SUDO))
  mocked.checkServerSudo.mockResolvedValue({ state: 'ready', problem: '' })
  await click(field(SUDO))
  await click(button('Review'))
  expect(dialog().textContent).toContain('SudoEnabled')
  await click(button('Apply to all'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['src'], { ...LEAVE, mode: '750', recursive: true, admin: true }, '')
})

it('says why sudo is not offered', async () => {
  await show()
  mocked.serverFileAccess.mockResolvedValue({ ...ACCESS, canElevate: false })
  await permissions('b.txt')
  expect(field(SUDO).disabled).toBe(true)
  expect(dialog().textContent).toContain('sudo is not installed')
})

it('changes owners by UID and GID, and refuses who does not exist', async () => {
  await show()
  await permissions('b.txt')
  await account('New group', 'web')
  await click(button('Numeric (UID/GID)'))
  expect(field('New GID').value).toBe('33')
  await account('New UID', '4242')
  expect(dialog().textContent).toContain('there is no user 4242')
  expect(button('Apply').disabled).toBe(true)
  await account('New UID', '1000')
  expect(dialog().textContent).toContain('app (UID 1000)')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/home/me', ['b.txt'], { ...LEAVE, owner: '1000', group: '33', numeric: true }, '')
})

it('confirms a change in a system folder also without recursive', async () => {
  DISK['/etc'] = [entry('hosts')]
  await show()
  await act(async () => useServerFiles.getState().go('left', '/etc'))
  await permissions('hosts')
  await click(button('600'))
  await click(button('Review'))
  expect(api.countServerTree).not.toHaveBeenCalled()
  expect(button('Apply').disabled).toBe(true)
  await fill(field('system folder'), 'web')
  await click(button('Apply'))
  expect(api.changeServerFileAccess).toHaveBeenLastCalledWith('web', '/etc', ['hosts'], { ...LEAVE, mode: '600' }, '')
})

it('counts and confirms before a recursive change', async () => {
  await show()
  mocked.countServerTree.mockResolvedValue({ files: 3, folders: 2, links: 1, complete: true })
  await permissions('b.txt')
  expect(dialog().textContent).not.toContain('Apply recursively')
  await click(button('Cancel'))
  await permissions('src')
  await click(button('644'))
  await click(field('Apply recursively'))
  expect(dialog().textContent).toContain('Directories need execute')
  await click(field('Files only'))
  expect(dialog().textContent).not.toContain('Directories need execute')
  await click(button('Review'))
  expect(api.countServerTree).toHaveBeenCalledWith('web', '/home/me', ['src'])
  expect(api.changeServerFileAccess).not.toHaveBeenCalled()
  expect(dialog().textContent).toContain('3 files')
  expect(dialog().textContent).not.toContain('directories')
  await click(button('Apply to all'))
  expect(api.changeServerFileAccess).toHaveBeenCalledWith('web', '/home/me', ['src'], { ...LEAVE, mode: '644', recursive: true, scope: 'files' }, '')
})

it('compresses and asks before replacing an archive', async () => {
  DISK['/home/me'] = [...DISK['/home/me'], entry('old.zip')]
  await show()
  mocked.compressServerFiles.mockResolvedValue(transfer({ kind: 'compress' }))
  await click(row('Left', 'b.txt'))
  await click(row('Left', 'src'), { ctrlKey: true })
  await menu(row('Left', 'src'))
  expect(item('Extract')).toBeUndefined()
  await click(item('Compress'))
  expect(field('Archive name').value).toBe('me')
  await fill(field('Archive name'), 'old')
  expect(button('Compress').disabled).toBe(true)
  await click(field('Replace it'))
  await click(button('Compress'))
  expect(api.compressServerFiles).toHaveBeenCalledWith('web', '/home/me', expect.arrayContaining(['b.txt', 'src']), '/home/me', 'old.zip', true)
})

it('extracts into a new folder, elsewhere when wanted', async () => {
  DISK['/home/me'] = [entry('src.tar.gz'), dir('src')]
  await show()
  mocked.extractServerArchive.mockResolvedValue(transfer({ kind: 'extract' }))
  await click(row('Left', 'src.tar.gz'))
  await menu(row('Left', 'src.tar.gz'))
  await click(item('Extract'))
  expect(field('New folder').value).toBe('src-2')
  await click(button('Browse'))
  await click(labelled(dialog(), 'src'))
  await fill(field('New folder'), 'out')
  await click(button('Extract'))
  expect(api.extractServerArchive).toHaveBeenCalledWith('web', '/home/me', 'src.tar.gz', '/home/me/src', 'out')
})

it('copies paths of one and of several items', async () => {
  expect(relativePath('/home/me', '/home/me/a b/c')).toBe('a b/c')
  expect(relativePath('/home/me', '/etc/hosts')).toBe('../../etc/hosts')
  expect(relativePath('C:/Users/me', 'D:/x')).toBe('D:/x')
  expect(pathsOf('pathAbsolute', 'C:/Users', '', ['a'])).toEqual(['C:\\Users\\a'])
  expect(pathsOf('pathAbsolute', '/', '/root', ["it's $x; y"])).toEqual(["/it's $x; y"])
  expect(pathsOf('pathParent', '/root/snap', '/root', ['a', 'b'])).toEqual(['/root/snap'])
  await show()
  await act(async () => useServerFiles.getState().go('left', '/home/me/src'))
  await click(row('Left', 'main.go'))
  await menu(row('Left', 'main.go'))
  await act(async () => {
    item('Copy Path').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await new Promise((r) => setTimeout(r, 50))
  })
  await click(item('Copy Relative Path'))
  expect(ClipboardSetText).toHaveBeenCalledWith('src/main.go')
})

it('orders the Actions dropdown and enables only what the selection allows', () => {
  const list = (...args: Parameters<typeof actionsMenu>) => actionsMenu(...args).map((e) => (e === '-' ? e : 'command' in e ? e.command : e.label))
  expect(list([entry('a')], 'x', false)).toEqual([
    'copy', 'compress', 'Copy Path', '-', 'newFolder', 'newFile', 'uploadFiles', 'uploadFolders', 'download', '-', 'permissions', 'refresh',
  ])
  expect(list([entry('a.tgz')], 'x', false)).toContain('extract')
  expect(list([dir('a.zip')], 'x', false)).not.toContain('extract')
  expect(actionsMenu([], 'x', false).flatMap((e) => (e !== '-' && e.disabled ? [e.label] : []))).toEqual([
    'Copy to target directory', 'Compress…', 'Copy Path', 'Download…', 'Edit Permissions',
  ])
})

it('connects a lost server before retrying, and reads the changed folder again', async () => {
  await show()
  await act(async () => useServerFiles.getState().applyTransfer(transfer({ state: 'failed', error: 'connection lost' })))
  await act(async () => useServersStore.setState((s) => ({ status: { ...s.status, db: status('offline') } })))
  mocked.checkServer.mockResolvedValue(status('online'))
  await click(labelled(container, 'Retry'))
  expect(api.checkServer).toHaveBeenCalledWith('db', true)
  expect(api.retryServerTransfer).toHaveBeenCalledWith('t1')
  vi.mocked(api.listServerFiles).mockClear()
  await act(async () => useServerFiles.getState().applyTransfer(transfer({ state: 'succeeded' })))
  expect(vi.mocked(api.listServerFiles).mock.calls).toEqual([['db', '/home/me']])
})

it('draws only the visible part of a huge folder', async () => {
  DISK['/big'] = Array.from({ length: 5000 }, (_, i) => entry(`f${i}`))
  await show()
  await act(async () => useServerFiles.getState().go('left', '/big'))
  expect(names('Left').length).toBeLessThan(120)
  const grid = panel('Left').querySelector('[role=grid]')!
  await act(async () => {
    grid.scrollTop = 33 * 2500
    grid.dispatchEvent(new Event('scroll'))
  })
  expect(names('Left')).toContain('f2500')
})

it('goes to a path that is typed, and stays where it is when that fails', async () => {
  await show()
  const bar = (side: 'Left' | 'Right') => panel(side).querySelector<HTMLInputElement>('input[aria-label="Path"]')
  const press = (k: string) => act(async () => void bar('Left')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  const pane = () => useServerFiles.getState().panes.left
  await click(labelled(panel('Left'), 'Edit path'))
  expect(bar('Left')!.value).toBe('/home/me')
  expect(bar('Right')).toBeNull()
  vi.mocked(api.listServerFiles).mockClear()
  await fill(bar('Left')!, ' /home/me/src ')
  await press('Enter')
  expect(vi.mocked(api.listServerFiles).mock.calls).toEqual([['web', '/home/me/src']])
  expect(names('Left')).toEqual(['main.go'])
  expect(bar('Left')).toBeNull()
  expect(pane().back.at(-1)).toBe('/home/me')

  // The last part of the path opens the field too, the ones before it go there.
  await click(labelled(panel('Left'), 'src'))
  const before = pane()
  await fill(bar('Left')!, '/root')
  await press('Enter')
  expect(panel('Left').querySelector('[role=alert]')!.textContent).toBe('/root: permission denied')
  expect(names('Left')).toEqual(['main.go'])
  expect({ ...pane() }).toEqual({ ...before })
  await press('Escape')
  expect([bar('Left'), pane().path]).toEqual([null, '/home/me/src'])

  await click(labelled(panel('Left'), 'Edit path'))
  await fill(bar('Left')!, '/home')
  await act(async () => bar('Left')!.blur())
  expect([bar('Left'), pane().path]).toEqual([null, '/home/me/src'])
  await click(labelled(panel('Left'), 'me'))
  expect(pane().path).toBe('/home/me')
})

it('drops a typed path that is given up while it is looked for', async () => {
  await show()
  await click(labelled(panel('Left'), 'Edit path'))
  let answer = (_: unknown) => {}
  vi.mocked(api.listServerFiles).mockReturnValueOnce(new Promise((r) => (answer = r)) as never)
  const input = panel('Left').querySelector<HTMLInputElement>('input[aria-label="Path"]')!
  await fill(input, '/slow')
  const press = (k: string) => act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  await press('Enter')
  await press('Escape')
  await act(async () => answer({ path: '/slow', entries: [] }))
  expect(useServerFiles.getState().panes.left).toMatchObject({ path: '/home/me', loading: false })
})
