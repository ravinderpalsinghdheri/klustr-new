import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { forgetFolders, foldersIn, rememberFolders } from '@/store/folderCache'
import { placesOf, useFolderPlaces } from '@/store/folderPlaces'
import { useServerFiles, type FileEntry, type FileLink } from '@/store/serverFiles'
import { CompressDialog } from './ArchiveDialogs'
import { PlacesMenu } from './PlacesMenu'
import { SmartPathInput } from './SmartPathInput'
import { commonStart, resolveTyped, splitTyped, withoutLast } from './typedPath'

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
Element.prototype.scrollIntoView = vi.fn()

const REMOTE: Record<string, string[]> = {
  '/': ['etc', 'home', 'root', 'var'],
  '/var': ['.hid', 'cache', 'lib', 'local', 'lock', 'log', 'www'],
  '/var/log': ['nginx'],
  '/var/www': ['my site'],
  '/home/me': ['docs'],
}
const LOCAL: Record<string, string[]> = { '/': ['mine'], '/home/me': [] }
const list = vi.mocked(api.listServerFolders)
const initial = { files: useServerFiles.getState(), places: useFolderPlaces.getState() }
const link = (state: string) => useServerFiles.setState({ links: { 'sftp:web': { id: 'sftp:web', state } as FileLink } })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  forgetFolders()
  useServerFiles.setState(initial.files, true)
  useFolderPlaces.setState(initial.places, true)
  link('connected')
  list.mockReset().mockImplementation(async (id, dir) => {
    const names = (id ? REMOTE : LOCAL)[dir]
    if (!names) throw dir === '/root' ? 'permission denied' : 'no such file or directory'
    return { path: dir, names, more: false }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const went = vi.fn()
const escaped = vi.fn()
function Field({ serverId }: { serverId: string }) {
  const [text, setText] = useState('')
  return (
    <SmartPathInput label="Path" serverId={serverId} base="/home/me" home="/home/me" value={text} onChange={setText} onGo={went} onEscape={escaped} onBlur={() => {}} enterGoes autoSelect />
  )
}
const show = async (serverId = 'sftp:web') => {
  went.mockReset()
  escaped.mockReset()
  await act(async () => root.render(<Field serverId={serverId} />))
}
const input = () => document.querySelector<HTMLInputElement>('[role=combobox]')!
const wait = (ms = 200) => act(() => vi.advanceTimersByTimeAsync(ms))
const put = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
const type = async (value: string) => {
  await put(value)
  await wait()
}
const press = async (key: string) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => void input().dispatchEvent(e))
  await wait()
  return e.defaultPrevented
}
const rows = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]
const offered = () => rows().map((r) => r.textContent)
const status = () => document.querySelector('[role=status]')?.textContent
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))

it('understands typed paths', () => {
  const at = (typed: string) => resolveTyped(typed, '/var/www', '/home/me')
  expect(['/a//b/', 'x y', '../log', '~', '~/a', './a/../b', '/../..', '.'].map(at)).toEqual([
    '/a/b', '/var/www/x y', '/var/log', '/home/me', '/home/me/a', '/var/www/b', '/', '/var/www',
  ])
  expect([resolveTyped('C:\\Users\\me', '', ''), resolveTyped('..', 'C:/', ''), resolveTyped('a\\b', '/x', '')]).toEqual(['C:/Users/me', 'C:/', '/x/a\\b'])
  expect(splitTyped('/var/lo')).toEqual({ head: '/var/', tail: 'lo' })
  expect([withoutLast('/var/log/'), withoutLast('/var/lo'), withoutLast('/'), withoutLast('a/'), withoutLast('../')]).toEqual(['/var/', null, null, '', null])
  expect(commonStart(['local', 'lock', 'log'])).toBe('lo')
})

it('offers the real folders for what is typed', async () => {
  await show()
  await type('/var')
  expect(offered()).toEqual(['cache', 'lib', 'local', 'lock', 'log', 'www'])
  await type('/var/lo')
  expect(offered()).toEqual(['local', 'lock', 'log'])
  expect(rows()[2].title).toBe('/var/log')
  expect(rows()[2].querySelector('.font-semibold')!.textContent).toBe('lo')
  await type('/var/.')
  expect(offered()).toEqual(['.hid'])
  await type('d')
  expect(offered()).toEqual(['docs'])
  await type('../../var/www/my')
  expect(offered()).toEqual(['my site'])
  await type('/var/zzz')
  expect(status()).toBe('No matching folders found')
  await type('/root/')
  expect([offered(), status()]).toEqual([[], 'permission denied'])
})

it('asks once per folder, and not for every key', async () => {
  await show()
  for (const text of ['/', '/v', '/va', '/var', '/var/', '/var/l']) await put(text)
  expect(status()).toContain('Looking')
  await wait()
  expect(list.mock.calls).toEqual([['sftp:web', '/var']])
  await type('/var/lo')
  expect(list).toHaveBeenCalledTimes(1)
  await Promise.all([foldersIn('sftp:web', '/'), foldersIn('sftp:web', '/')])
  expect(list).toHaveBeenCalledTimes(2)
  rememberFolders('sftp:web', '/var', [{ name: 'lonely', type: 'dir' } as FileEntry])
  await type('/var/lon')
  expect(offered()).toEqual(['lonely'])
  await wait(16_000)
  await type('/var/lo')
  expect(offered()).toEqual(['local', 'lock', 'log'])
})

it('drops an answer that comes too late', async () => {
  await show()
  let answer = (_: unknown) => {}
  list.mockReturnValueOnce(new Promise((r) => (answer = r)) as never)
  await type('/slow/')
  await type('/var/w')
  await act(async () => answer({ path: '/slow', names: ['old'], more: false }))
  expect(offered()).toEqual(['www'])
})

it('is worked with the keyboard', async () => {
  await show()
  await type('/var/l')
  await press('Tab')
  expect(input().value).toBe('/var/l')
  expect(rows()[0].getAttribute('aria-selected')).toBe('true')
  await type('/var/c')
  await press('Tab')
  expect(input().value).toBe('/var/cache/')
  await type('/var/lo')
  await press('ArrowUp')
  await press('Enter')
  expect(went).toHaveBeenCalledWith('/var/log/')
  await type('/var/loc')
  await press('Escape')
  expect([rows().length, escaped.mock.calls.length]).toEqual([0, 0])
  await press('Enter')
  expect(went).toHaveBeenLastCalledWith('/var/loc')
  await press('Escape')
  expect(escaped).toHaveBeenCalledTimes(1)
  // With no list, Tab moves on as everywhere.
  expect(await press('Tab')).toBe(false)
  await type('/var/log/')
  act(() => input().setSelectionRange(9, 9))
  await press('Backspace')
  expect(input().value).toBe('/var/')
})

it('takes a folder with a click and opens it with two', async () => {
  await show()
  await type('/var/w')
  await click(rows()[0])
  await wait(300)
  await wait()
  expect(input().value).toBe('/var/www/')
  expect(offered()).toEqual(['my site'])
  await click(rows()[0])
  await click(rows()[0])
  expect(went).toHaveBeenCalledWith('/var/www/my site/')
})

it('never mixes computers, and shows no folders without a connection', async () => {
  await show('')
  await type('/')
  expect(offered()).toEqual(['mine'])
  await show()
  await type('/v')
  expect(offered()).toEqual(['var'])
  await act(async () => link('failed'))
  expect(offered()).toEqual([])
  expect(status()).toContain('Not connected')
  list.mockClear()
  await act(async () => link('connected'))
  await wait()
  expect(list).toHaveBeenCalledTimes(1)
})

it('keeps recent and favourite folders for each computer', async () => {
  const places = useFolderPlaces.getState()
  for (let i = 0; i < 15; i++) places.visited('sftp:web', `/d${i}`)
  places.visited('sftp:web', '/d9')
  places.toggleFavourite('sftp:web', '/etc/nginx')
  places.toggleFavourite('', '/mine')
  const of = (id: string) => placesOf(id)(useFolderPlaces.getState())
  expect(of('web').recent.slice(0, 3)).toEqual(['/d9', '/d14', '/d13'])
  expect([of('web').recent.length, of('web').favourites, of('').favourites, of('ftp:web').favourites]).toEqual([12, ['/etc/nginx'], ['/mine'], []])
  expect(localStorage.getItem('klustr.folderPlaces')).toContain('/etc/nginx')

  vi.useRealTimers()
  await act(async () => root.render(<PlacesMenu serverId="sftp:web" path="/d9" onGo={went} />))
  const open = () => act(async () => void container.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const item = (text: string) => [...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent!.includes(text))!
  await open()
  await click(item('/etc/nginx'))
  expect(went).toHaveBeenLastCalledWith('/etc/nginx')
  await open()
  await click(item('Add this folder'))
  expect(of('web').favourites).toEqual(['/d9', '/etc/nginx'])
  await open()
  await click(document.querySelector('[aria-label="Remove /etc/nginx from favourites"]')!)
  expect(of('web').favourites).toEqual(['/d9'])
  await click(item('Clear recent'))
  expect(of('web').recent).toEqual([])
  act(() => places.forget('web'))
  expect([of('web').favourites, of('').favourites]).toEqual([[], ['/mine']])
})

it('does not compress into the old folder while a new one is typed', async () => {
  const listing = vi.mocked(api.listServerFiles)
  listing.mockReset().mockImplementation(async (_, path) => (path === '/var/www' ? { path, entries: [] } : Promise.reject('no such file or directory')) as never)
  vi.mocked(api.compressServerFiles).mockResolvedValue({} as never)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <CompressDialog serverId="sftp:web" where="web" dir="/home/me" home="/home/me" all={[]} entries={[{ name: 'a', type: 'dir' } as FileEntry]} onStarted={() => {}} onClose={() => {}} />
      </TooltipProvider>,
    ),
  )
  const start = () => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find((b) => b.textContent === 'Compress')!
  const leave = () => act(async () => void input().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(start().disabled).toBe(false)
  await type('/var/gone')
  expect(start().disabled).toBe(true)
  await leave()
  expect(document.querySelector('[role=alert]')!.textContent).toBe('/var/gone: no such file or directory')
  expect(start().disabled).toBe(true)
  await type('/var/w')
  await press('ArrowDown')
  await press('Enter')
  expect(input().value).toBe('/var/www')
  await click(start())
  expect(api.compressServerFiles).toHaveBeenCalledWith('sftp:web', '/home/me', ['a'], '/var/www', 'a.zip', false)
})
