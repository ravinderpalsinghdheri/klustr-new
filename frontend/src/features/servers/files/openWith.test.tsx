import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api, type AppsApp } from '@/lib/api'
import { choiceFor, EDITOR, suited, systemDefault, typeFrom, typeLabel, typeOf, useInstalledApps, useOpenWith, VIEWER } from '@/store/openWith'
import { useServerFiles, type FileEntry, type FileLink } from '@/store/serverFiles'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { model } from '@/test/model'
import { openWithMenu } from './openWithMenu'
import { ServerTransferView } from './ServerTransferView'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})
vi.mock('@/lib/monaco', () => ({ Editor: ({ value }: { value: string }) => <pre>{value}</pre>, DiffEditor: () => null }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const app = (id: string, over: Partial<AppsApp> = {}): AppsApp => ({ id, name: id, path: `/usr/bin/${id}`, icon: '', text: false, extensions: [], ...over })
const code = app('code', { name: 'Visual Studio Code', text: true, icon: 'data:image/png;base64,eA==' })
const kate = app('kate', { name: 'Kate', text: true })
const gnome = app('gnome-text-editor', { name: 'Text Editor', text: true, extensions: ['txt'] })
const loupe = app('loupe', { name: 'Image Viewer', extensions: ['png'] })
const vlc = app('vlc', { name: 'VLC', extensions: ['ts', 'mp4'] })
const apps = [gnome, loupe, kate, code, vlc]
const defaults = { txt: gnome.id, png: loupe.id, ts: vlc.id }
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), ui: useUIStore.getState(), found: useInstalledApps.getState(), own: useOpenWith.getState() }
const web = model<Server>({ id: 'web', name: 'web', host: '10.0.0.5', port: 22, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const entry = (name: string): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, hidden: name.startsWith('.'), uid: '', gid: '', owner: '', group: '',
})

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useServerFiles.setState(initial.files, true)
  useServersStore.setState({ ...initial.servers, servers: [web], loaded: true, filesFor: 'web' }, true)
  useUIStore.setState(initial.ui, true)
  useInstalledApps.setState(initial.found, true)
  useOpenWith.setState(initial.own, true)
  vi.clearAllMocks()
  vi.mocked(api.listApps).mockResolvedValue({ apps, defaults })
  vi.mocked(api.openLocalFile).mockResolvedValue(undefined)
  vi.mocked(api.readServerTextFile).mockResolvedValue({ text: 'hello', binary: false, size: 5, modified: '' })
  vi.mocked(api.listServerFiles).mockImplementation((id) =>
    Promise.resolve(id === '' ? { path: '/home/u', entries: [entry('a.yaml'), entry('b.png'), entry('c.bin')] } : { path: '/srv', entries: [entry('r.yaml')] }))
  vi.mocked(api.openFileLink).mockResolvedValue(model<FileLink>({
    id: 'sftp:web', serverId: 'web', protocol: 'sftp', host: '10.0.0.5', port: 22, user: 'me', address: '10.0.0.5', state: 'connected',
    problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, certificate: { fingerprint: '', subject: '', expires: '' },
    try: 0, tries: 0, again: false, failure: null as unknown as FileLink['failure'], notice: '', lastConnected: '', revision: 0,
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const show = () => act(async () => root.render(<TooltipProvider><ServerTransferView serverId="web" /></TooltipProvider>))
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const press = (label: string) => click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!)
const option = (name: string) => [...dialog()!.querySelectorAll('[role=option]')].find((o) => o.textContent === name)!
const twice = (name: string) => act(async () => void container.querySelector(`[data-name="${name}"]`)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('knows the type of a file by its name', () => {
  expect(['a.YAML', '.env', 'prod.env', 'Dockerfile', 'x.tar.gz', 'odd.'].map(typeOf)).toEqual(['.yaml', '.env', '.env', 'dockerfile', '.gz', 'odd.'])
  expect(['yaml', ' *.YML ', '.env', 'Dockerfile', '', 'a/b', 'a.b', '*'].map(typeFrom)).toEqual(['.yaml', '.yml', '.env', 'dockerfile', null, null, null, null])
  expect([typeLabel('.yaml'), typeLabel('dockerfile')]).toEqual(['.yaml', 'Dockerfile'])
})

it('suggests what suits a type and falls back when a default is gone', () => {
  const names = (t: string) => suited(t, apps, systemDefault(t, { apps, systemDefaults: defaults })?.id).map((a) => a.id)
  expect(names('.png')).toEqual(['loupe'])
  expect(names('.yaml')).toEqual(['gnome-text-editor', 'code', 'kate'])
  // To the system .ts is a video.
  expect(names('.ts')).toEqual(['gnome-text-editor', 'code', 'kate', 'vlc'])
  expect(names('.mp4')).toEqual(['vlc'])
  expect(suited('.conf', apps).map((a) => a.id)).toEqual(['code', 'kate', 'gnome-text-editor'])

  const pick = (t: string, own = {}, list = apps) => choiceFor(t, list, defaults, own)
  expect(pick('.yaml').app?.id).toBe('gnome-text-editor')
  expect(pick('.yaml', { '.yaml': code }).app?.id).toBe('code')
  expect(pick('.yaml', { '.yaml': VIEWER }).app).toEqual(VIEWER)
  expect(pick('.yaml', { '.yaml': { id: 'gone', name: 'Gone' } })).toMatchObject({ app: { id: 'gnome-text-editor' }, missing: 'Gone' })
  expect(pick('.yaml', {}, []).app).toEqual(EDITOR)
  expect(pick('.bin').app).toBeNull()
  expect(pick('constructor').app?.id).toBe('gnome-text-editor')
})

it('lists the applications of this computer, and Nemesis first for a server', () => {
  const menu = (name: string, kind: 'local' | 'sftp', own = {}) =>
    openWithMenu(name, kind, { apps, systemDefaults: defaults, defaults: own }).map((e) => (e === '-' ? '-' : `${e.checked ? '✓' : ''}${e.command}`))
  expect(menu('a.yaml', 'local', { '.yaml': code })).toEqual(['with:gnome-text-editor', '✓with:code', 'with:kate', 'edit', 'view', '-', 'setDefault', 'chooseApp', 'manageApps'])
  expect(menu('b.png', 'local')).toEqual(['✓with:loupe', '-', 'setDefault', 'chooseApp', 'manageApps'])
  // Chosen although it does not say it opens this type.
  expect(menu('b.png', 'local', { '.png': vlc })).toEqual(['with:loupe', '✓with:vlc', '-', 'setDefault', 'chooseApp', 'manageApps'])
  expect(menu('c.bin', 'local')).toEqual(['setDefault', 'chooseApp', 'manageApps'])
  expect(menu('r.yaml', 'sftp')).toEqual(['with:gnome-text-editor', 'with:code', 'with:kate', '✓edit', 'view', '-', 'setDefault', 'chooseApp', 'manageApps'])
  expect(menu('r.yaml', 'sftp', { '.yaml': code })[1]).toBe('✓with:code')
  expect(menu('r.png', 'sftp')).toEqual(['with:loupe', '-', 'setDefault', 'chooseApp', 'manageApps'])
})

it('opens the file itself with its default application', async () => {
  const warn = vi.spyOn(toast, 'warning')
  await show()
  await twice('a.yaml')
  expect(vi.mocked(api.openLocalFile).mock.calls).toEqual([[gnome.id, '/home/u/a.yaml']])
  act(() => useOpenWith.getState().setDefault('.yaml', { id: 'gone', name: 'Gone' }))
  await twice('a.yaml')
  expect(vi.mocked(api.openLocalFile)).toHaveBeenLastCalledWith(gnome.id, '/home/u/a.yaml')
  expect(warn).toHaveBeenCalledWith('Gone is not installed any more', { description: 'a.yaml opens with Text Editor instead.' })
  expect(vi.mocked(api.startServerTransfer)).not.toHaveBeenCalled()

  act(() => useOpenWith.getState().restore())
  vi.mocked(api.openLocalFile).mockClear()
  await twice('r.yaml')
  expect(vi.mocked(api.readServerTextFile)).toHaveBeenLastCalledWith('sftp:web', '/srv/r.yaml')
  expect(vi.mocked(api.openLocalFile)).not.toHaveBeenCalled()
})

it('asks for an application when none is known, and keeps it when told to', async () => {
  await show()
  await twice('c.bin')
  expect(dialog()?.textContent).toContain('Choose an application')
  await type(dialog()!.querySelector('input')!, 'vl')
  expect([...dialog()!.querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual(['VLC'])
  await click(option('VLC'))
  await click([...dialog()!.querySelectorAll('label')].find((l) => l.textContent?.startsWith('Always open .bin'))!.querySelector('input')!)

  // One that does not start does not become the default.
  vi.mocked(api.openLocalFile).mockRejectedValueOnce('vlc ended at once')
  await press('Open')
  expect(useOpenWith.getState().defaults).toEqual({})
  expect(dialog()).not.toBeNull()
  await press('Open')
  expect(vi.mocked(api.openLocalFile)).toHaveBeenLastCalledWith('vlc', '/home/u/c.bin')
  expect(useOpenWith.getState().defaults).toEqual({ '.bin': { id: 'vlc', name: 'VLC' } })
  expect(dialog()).toBeNull()
})

it('sets, changes, removes and restores defaults', async () => {
  await show()
  const actions = [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.includes('ctions'))!
  await act(async () => void actions.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await click([...document.querySelectorAll('[role=menuitem]')].find((i) => i.textContent === 'Default Applications…')!)
  await type(dialog()!.querySelector('input')!, 'Dockerfile')
  await press('Choose Application…')
  await click(option('Kate'))
  await press('Set as Default')
  expect(useOpenWith.getState().defaults).toEqual({ dockerfile: { id: 'kate', name: 'Kate' } })
  expect(JSON.parse(localStorage.getItem('klustr.openWith')!).state.defaults).toEqual({ dockerfile: { id: 'kate', name: 'Kate' } })

  vi.mocked(api.pickApp).mockResolvedValue(app('/opt/my', { name: 'my' }))
  await press('Change')
  await press('Browse…')
  await press('Set as Default')
  expect(useOpenWith.getState().defaults.dockerfile).toEqual({ id: '/opt/my', name: 'my' })
  await press('Refresh')
  expect(vi.mocked(api.listApps)).toHaveBeenLastCalledWith(true)
  await press('Remove the default for Dockerfile')
  expect(useOpenWith.getState().defaults).toEqual({})
  act(() => useOpenWith.getState().setDefault('.md', { id: 'gone', name: 'Gone' }))
  expect(dialog()!.textContent).toContain('not installed')
})
