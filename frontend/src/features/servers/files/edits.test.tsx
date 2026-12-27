import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api, type AppsApp } from '@/lib/api'
import { useInstalledApps, useOpenWith } from '@/store/openWith'
import { useServerEdits, type Edit } from '@/store/serverEdits'
import { useServerFiles, type FileEntry, type FileLink } from '@/store/serverFiles'
import { useServersStore, type Server } from '@/store/servers'
import { model } from '@/test/model'
import { EditsHost } from './EditDialogs'
import { ServerTransferView } from './ServerTransferView'

const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
vi.mock('@/lib/runtime', async (original) => ({
  ...(await original<object>()),
  EventsOn: (name: string, fn: (...args: unknown[]) => void) => {
    listeners.set(name, fn)
    return () => listeners.delete(name)
  },
}))
vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})
vi.mock('@/lib/monaco', () => ({
  Editor: ({ value }: { value: string }) => <pre>{value}</pre>,
  DiffEditor: ({ original, modified }: { original: string; modified: string }) => <pre>{`${original}|${modified}`}</pre>,
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const code: AppsApp = { id: 'code', name: 'Code', path: '/usr/bin/code', icon: '', text: true, extensions: [] }
const web = model<Server>({ id: 'web', name: 'web', host: '10.0.0.5', port: 22, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const entry = (name: string): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, hidden: false, uid: '', gid: '', owner: '', group: '',
})
const edit = (over: Partial<Edit> = {}): Edit => ({
  id: 'e1', linkId: 'sftp:web', serverId: 'web', server: 'web', file: '/srv/r.yaml', local: '/c/e1/file/r.yaml', appId: 'code', appName: 'Code',
  state: 'synced', problem: '', left: false, lastSaved: '', lastSynced: '2026-01-02T03:04:05Z', revision: 1, ...over,
})
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), found: useInstalledApps.getState(), own: useOpenWith.getState(), edits: useServerEdits.getState() }

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useServerFiles.setState(initial.files, true)
  useServersStore.setState({ ...initial.servers, servers: [web], loaded: true, filesFor: 'web' }, true)
  useInstalledApps.setState(initial.found, true)
  useOpenWith.setState(initial.own, true)
  useServerEdits.setState(initial.edits, true)
  vi.clearAllMocks()
  vi.mocked(api.listApps).mockResolvedValue({ apps: [code], defaults: {} })
  vi.mocked(api.listServerEdits).mockResolvedValue([])
  vi.mocked(api.openServerFileWith).mockResolvedValue(edit())
  vi.mocked(api.listServerFiles).mockImplementation((id) => Promise.resolve({ path: id === '' ? '/home/u' : '/srv', entries: [entry(id === '' ? 'a.yaml' : 'r.yaml')] }))
  vi.mocked(api.closeFileLink).mockResolvedValue(model<FileLink>({ id: 'sftp:web', state: 'disconnected', revision: 9 }))
  vi.mocked(api.openFileLink).mockResolvedValue(model<FileLink>({
    id: 'sftp:web', serverId: 'web', protocol: 'sftp', host: '10.0.0.5', port: 22, user: 'me', address: '10.0.0.5', state: 'connected',
    problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, certificate: { fingerprint: '', subject: '', expires: '' },
    try: 0, tries: 0, again: false, failure: null as unknown as FileLink['failure'], notice: '', lastConnected: '', revision: 1,
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const show = () => act(async () => root.render(<TooltipProvider><ServerTransferView serverId="web" /><EditsHost /></TooltipProvider>))
const tell = (name: string, ...args: unknown[]) => act(async () => listeners.get(name)!(...args))
const dialog = () => document.querySelector<HTMLElement>('[role=dialog],[role=alertdialog]')
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const press = (label: string, within: ParentNode = dialog()!) =>
  click([...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!)
const twice = (name: string) => act(async () => void container.querySelector(`[data-name="${name}"]`)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
const list = () => container.querySelector<HTMLElement>('[aria-label=Editing]')

it('opens a server file in the chosen application and lists it', async () => {
  await show()
  expect(list()).toBeNull()
  act(() => useOpenWith.getState().setDefault('.yaml', code))
  vi.mocked(api.openServerFileWith).mockRejectedValueOnce('this file is larger than 20 MB')
  await twice('r.yaml')
  expect(vi.mocked(api.openServerFileWith)).toHaveBeenLastCalledWith('sftp:web', '/srv/r.yaml', 'code', 'Code', false)
  expect(dialog()?.textContent).toContain('larger than 20 MB')
  await press('Open')
  expect(vi.mocked(api.openServerFileWith)).toHaveBeenLastCalledWith('sftp:web', '/srv/r.yaml', 'code', 'Code', true)
  expect(list()?.textContent).toContain('r.yaml')
  expect(list()?.textContent).toContain('Synced')
  await tell('servers:edit', edit({ state: 'failed', problem: 'permission denied', revision: 3 }))
  // An older state that arrives late changes nothing.
  await tell('servers:edit', edit({ state: 'uploading', revision: 2 }))
  expect(list()?.textContent).toContain('Upload Failed')
  await press('Retry', list()!)
  expect(vi.mocked(api.uploadServerEdit).mock.calls).toEqual([['e1']])
  await press('Stop editing r.yaml', list()!)
  expect(vi.mocked(api.closeServerEdit)).not.toHaveBeenCalled()
  await press('Discard')
  expect(vi.mocked(api.closeServerEdit).mock.calls).toEqual([['e1']])
  await tell('servers:edit', edit({ state: 'closed', revision: 4 }))
  expect(list()).toBeNull()
})

it('asks about a conflict and replaces only when told to', async () => {
  vi.mocked(api.listServerEdits).mockResolvedValue([edit()])
  vi.mocked(api.readServerTextFile).mockImplementation((id) => Promise.resolve({ text: id === '' ? 'mine' : 'theirs', binary: false, size: 1, modified: '' }))
  await show()
  await tell('servers:edit', edit({ state: 'conflict', problem: 'the file was changed on the server meanwhile', revision: 2 }))
  expect(dialog()?.textContent).toContain('r.yaml was changed on web')
  await press('Compare Changes')
  await act(async () => new Promise((done) => setTimeout(done, 20)))
  expect(dialog()?.textContent).toContain('theirs|mine')
  await press('Cancel')
  expect(dialog()).toBeNull()
  expect(vi.mocked(api.replaceWithServerEdit)).not.toHaveBeenCalled()
  await press('Resolve…', list()!)
  await press('Replace Remote File')
  expect(vi.mocked(api.replaceWithServerEdit).mock.calls).toEqual([['e1']])
})

it('asks before disconnecting and before closing the app', async () => {
  vi.mocked(api.listServerEdits).mockResolvedValue([edit({ state: 'changed' })])
  await show()
  await press('Disconnect', container)
  expect(vi.mocked(api.closeFileLink)).not.toHaveBeenCalled()
  vi.mocked(api.flushServerEdits).mockResolvedValue([edit({ state: 'failed', problem: 'permission denied', revision: 2 })])
  await press('Upload and Disconnect')
  expect(dialog()?.textContent).toContain('Some files were not uploaded')
  expect(vi.mocked(api.closeFileLink)).not.toHaveBeenCalled()
  await press('Cancel')

  await tell('servers:edits-closing', 1)
  vi.mocked(api.flushServerEdits).mockImplementation(async () => {
    useServerEdits.getState().apply(edit({ revision: 5 }))
    return []
  })
  await press('Upload and Close')
  expect(vi.mocked(api.closeMainWindow)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.closeServerEdit)).not.toHaveBeenCalled()

  await tell('servers:edit', edit({ state: 'disconnected', revision: 6 }))
  await press('Disconnect', container)
  await press('Discard')
  expect(vi.mocked(api.closeServerEdit).mock.calls).toEqual([['e1']])
  expect(vi.mocked(api.closeFileLink).mock.calls).toEqual([['sftp:web']])
})

it('reminds of what was not uploaded the last time', async () => {
  const warn = vi.spyOn(toast, 'warning')
  vi.mocked(api.listServerEdits).mockResolvedValue([edit({ state: 'changed', left: true })])
  await show()
  expect(warn).toHaveBeenCalledWith('1 file not uploaded last time', expect.objectContaining({ description: 'r.yaml on web' }))
  expect(list()?.textContent).toContain('From the last time')
})
