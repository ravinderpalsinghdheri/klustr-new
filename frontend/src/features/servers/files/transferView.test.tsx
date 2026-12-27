import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { model } from '@/test/model'
import { useServerFiles, type FileEntry, type FileLink, type Transfer } from '@/store/serverFiles'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { crumbs, parentPath, placeKind, placeOf } from './fileInfo'
import { savedLogin, saveLogin, standardLogin } from './linkLogin'
import { paneMenu } from './paneActions'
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
const initial = { files: useServerFiles.getState(), servers: useServersStore.getState(), ui: useUIStore.getState() }
const web = model<Server>({ id: 'web', name: 'web', host: '10.0.0.5', port: 2222, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, type: 'file', toDir: false, target: '', size: 1, modified: '2026-01-02T03:04:05Z', mode: '-rw-r--r--', perm: 0o644, ...over,
})
const link = (over: Partial<FileLink> = {}): FileLink => ({
  id: 'sftp:web', serverId: 'web', protocol: 'sftp', host: '10.0.0.5', port: 2222, user: 'me', address: '10.0.0.5', state: 'connected',
  problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, certificate: { fingerprint: '', subject: '', expires: '' }, ...over,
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
  void api.listServerFiles
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  vi.mocked(api.listServerFiles).mockImplementation((id) =>
    Promise.resolve(id === '' ? { path: '/home/u', entries: [entry('up.txt')] } : { path: '/srv', entries: [entry('down.txt')] }),
  )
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
  expect(container.querySelector('[role=status]')?.textContent).toBe('Disconnected')
  expect(mocked.disconnectServer?.mock.calls ?? []).toEqual([])
  await click(button('Close file transfer'))
  expect(useServersStore.getState().filesFor).toBeNull()
})

it('refreshes this computer after a download and offers pause and resume', async () => {
  await show()
  vi.mocked(api.listServerFiles).mockClear()
  await act(async () => useServerFiles.getState().applyTransfer(transfer()))
  await click(button('Pause'))
  expect(mocked.pauseServerTransfer.mock.calls).toEqual([['t1']])
  // Closing the window or the link would end it, so that is asked first.
  await click(button('Disconnect'))
  expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('1 transfer will stop')
  expect(vi.mocked(api.closeFileLink)).not.toHaveBeenCalled()
  await click(button('Cancel'))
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
  expect(commands('local')).toEqual(['open', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder'])
  expect(commands('ftp')).toEqual(['open', 'copy', 'rename', 'delete', '-', 'refresh', 'newFolder', '-', 'uploadFiles', 'uploadFolders'])
  expect(commands('sftp')).toContain('permissions')
  expect([placeKind(''), placeKind(null), placeKind('ftp:web'), placeKind('web')]).toEqual(['local', 'server', 'ftp', 'server'])
  expect([placeOf([web], '')?.name, placeOf([web], 'sftp:web')?.name, placeOf([web], 'sftp:gone')]).toEqual(['This computer', 'web', undefined])
  expect([parentPath('C:/a/b'), parentPath('C:/a'), parentPath('C:/')]).toEqual(['C:/a', 'C:/', 'C:/'])
  expect(crumbs('C:/a').map((c) => c.path)).toEqual(['C:/', 'C:/a'])
})
