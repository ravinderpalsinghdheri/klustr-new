import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { ClipboardSetText } from '@/lib/runtime'
import { model } from '@/test/model'
import { selectOpenSessions, useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { SessionDrawer } from './SessionDrawer'
import { planMove } from './useTabReorder'
import { highlightShell, spansOf } from './shellHighlight'
// Loaded up front: the panel's own lazy import is slow on a busy machine.
import './SshTerminal'

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (data: string) => void>() }))
vi.mock('@/lib/runtime', () => ({
  EventsOn: (name: string, callback: (data: string) => void) => {
    listeners.set(name, callback)
    return () => listeners.delete(name)
  },
  ClipboardSetText: vi.fn().mockResolvedValue(true),
  ClipboardGetText: vi.fn(),
}))
vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn()) }) }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  disconnect() {}
})
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const initial = useServersStore.getState()
const server = (id: string, over: Partial<Server> = {}) =>
  model<Server>({ id, name: id, host: '10.0.0.5', port: 2222, user: 'deploy', auth: 'agent', keyPath: '', role: '', tags: [], ...over })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let shells: number
beforeEach(async () => {
  shells = 0
  listeners.clear()
  for (const fn of Object.values(mocked)) fn.mockReset()
  for (const name of ['attachServerTerminal', 'stopServerTerminal', 'resizeServerTerminal', 'sendServerTerminalInput']) {
    mocked[name].mockResolvedValue(undefined)
  }
  mocked.openServerTerminal.mockImplementation(async () => `ssh-${++shells}`)
  useServersStore.setState(
    {
      ...initial,
      servers: [server('web'), server('db', { host: 'db.internal' })],
      status: { web: model<ServerStatus>({ state: 'online' }) },
    },
    true,
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<SessionDrawer />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))))
const open = async (id: string) => {
  await act(async () => useServersStore.getState().openSession(id))
  await settle()
  // The panel loads the terminal lazily, which takes a while on a busy machine.
  const loaded = () => container.querySelectorAll('.xterm').length === useServersStore.getState().sessions.length
  for (let i = 0; i < 100 && !loaded(); i++) await settle()
  expect(loaded()).toBe(true)
  await settle()
}
const emit = async (name: string, data: string) => {
  await act(async () => listeners.get(name)?.(data))
  await settle()
}
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!
const press = async (label: string) => {
  await act(async () => button(label).click())
  await settle()
}
const dots = () => [...container.querySelectorAll('[role=img]')].map((d) => d.getAttribute('aria-label'))
const bar = () => container.querySelector('[aria-label="SSH connection"]')!.textContent

it('gives each tab its own shell and shows how the connection really is', async () => {
  await open('web')
  await open('db')
  expect(mocked.openServerTerminal.mock.calls.map((c) => c[0])).toEqual(['web', 'db'])
  expect(mocked.attachServerTerminal.mock.calls).toEqual([['ssh-1'], ['ssh-2']])
  expect(dots()).toEqual(['Connected', 'Connected'])
  expect(bar()).toBe('ConnectedUserdeployHostdb.internalPort2222AuthSSH Agent')
  expect(container.querySelector('[aria-label="SSH connection"] button')).toBeNull()

  await emit('term:close:ssh-2', '')
  expect(dots()).toEqual(['Connected', 'Disconnected'])
  expect(bar()).toBe('DisconnectedUserdeployHostdb.internalPort2222AuthSSH Agent')
  expect(container.querySelector('[aria-label="SSH connection"] button')).toBeNull()

  await press('Reconnect')
  expect(mocked.openServerTerminal).toHaveBeenCalledTimes(3)
  expect(dots()).toEqual(['Connected', 'Connected'])
  await emit('term:close:ssh-1', 'connection lost')
  expect(dots()).toEqual(['Disconnected', 'Connected'])
})

it('reconnects on a new shell and keeps the output of the old one', async () => {
  await open('web')
  await emit('term:out:ssh-1', 'first output\r\n')
  await press('Reconnect')
  expect(mocked.stopServerTerminal.mock.calls).toEqual([['ssh-1']])
  expect(listeners.has('term:out:ssh-1')).toBe(false)
  await emit('term:out:ssh-2', 'second output\r\n')
  await press('Copy output')
  const copied = vi.mocked(ClipboardSetText).mock.lastCall![0]
  expect(copied).toMatch(/first output[\s\S]*connecting to web[\s\S]*second output$/)
  await press('Clear terminal')
  await press('Copy output')
  expect(vi.mocked(ClipboardSetText).mock.lastCall![0]).not.toContain('output')
})

it('reports a connection that fails, and stops one whose tab was closed meanwhile', async () => {
  mocked.openServerTerminal.mockRejectedValueOnce(new Error('no connection to 10.0.0.5:2222: i/o timeout'))
  await open('web')
  expect(dots()).toEqual(['Disconnected'])
  await press('Copy output')
  expect(vi.mocked(ClipboardSetText).mock.lastCall![0]).toContain('# not connected: no connection to 10.0.0.5:2222')

  let arrive = (_: string) => {}
  mocked.openServerTerminal.mockReturnValueOnce(new Promise<string>((done) => (arrive = done)))
  await press('Reconnect')
  expect(dots()).toEqual(['Connecting…'])
  await press('Close session')
  await answer('Close session')
  await act(async () => arrive('ssh-late'))
  expect(mocked.stopServerTerminal).toHaveBeenLastCalledWith('ssh-late')
  expect(store().sessions).toEqual([])
})

it('fills the window above the status bar and goes back', async () => {
  await open('web')
  const drawer = container.firstElementChild as HTMLElement
  const height = drawer.style.height
  await press('Fullscreen')
  expect(drawer.className).toContain('fixed')
  expect(drawer.style.height).toContain('100vh')
  expect(document.activeElement?.className).toBe('xterm-helper-textarea')
  await press('Exit fullscreen')
  expect(drawer.className).not.toContain('fixed')
  expect(drawer.style.height).toBe(height)
})

const dialog = () => document.querySelector('[role=alertdialog]')
const answer = async (label: string) => {
  await act(async () => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
  await settle()
}
const tabs = () => [...container.querySelectorAll('[aria-current]')].map((t) => t.textContent)
const store = () => useServersStore.getState()

it('hides the panel without ending anything, and shows the same output again', async () => {
  await open('web')
  await press('Hide panel (sessions keep running)')
  const drawer = container.firstElementChild as HTMLElement
  expect(drawer.style.height).toBe('0px')
  expect(drawer.hasAttribute('inert')).toBe(true)
  await emit('term:out:ssh-1', 'while hidden\r\n')
  expect(selectOpenSessions(store())).toBe(1)
  expect(mocked.stopServerTerminal).not.toHaveBeenCalled()
  await act(async () => store().setDrawerOpen(true))
  await press('Copy output')
  expect(vi.mocked(ClipboardSetText).mock.lastCall![0]).toContain('while hidden')
  expect(mocked.openServerTerminal).toHaveBeenCalledTimes(1)
})

it('closes one session after asking, and goes to the tab next to it', async () => {
  await open('web')
  await open('web')
  await open('db')
  expect(tabs()).toEqual(['web', 'web (2)', 'db'])
  await act(async () => store().setActiveSession(store().sessions[1].id))
  const second = () => container.querySelectorAll<HTMLElement>('[aria-label="Close session"]')[1]
  await act(async () => second().click())
  expect(dialog()!.textContent).toContain('This will disconnect from web. Any running command may stop.')
  await answer('Cancel')
  expect(dialog()).toBeNull()
  expect(mocked.stopServerTerminal).not.toHaveBeenCalled()
  expect(document.activeElement?.className).toBe('xterm-helper-textarea')

  await act(async () => second().click())
  await answer('Close session')
  expect(mocked.stopServerTerminal.mock.calls).toEqual([['ssh-2']])
  expect(tabs()).toEqual(['web', 'db'])
  expect(listeners.has('term:out:ssh-2')).toBe(false)
  expect(store().activeSessionId).toBe(store().sessions[1].id)
  await open('web')
  expect(tabs()).toEqual(['web', 'db', 'web (2)'])
})

it('closes every session with the panel, asking only when one is connected', async () => {
  await open('web')
  await open('db')
  await press('Close all sessions')
  expect(dialog()!.textContent).toContain('This will disconnect 2 sessions. Any running commands may stop.')
  await answer('Close all')
  expect(mocked.stopServerTerminal.mock.calls.map((c) => c[0]).sort()).toEqual(['ssh-1', 'ssh-2'])
  expect(store()).toMatchObject({ sessions: [], activeSessionId: null, drawerOpen: false })

  await open('web')
  await press('Close all sessions')
  expect(dialog()!.textContent).toContain('This will disconnect 1 session. ')
  await answer('Cancel')
  await emit('term:close:ssh-3', '')
  await press('Close all sessions')
  expect(dialog()).toBeNull()
  expect(store().sessions).toEqual([])
})

it('tells prompts, failures and successes by their wording', () => {
  const tones = (text: string) => spansOf(text).map((s) => `${s.tone}:${text.slice(s.from, s.to)}`)
  expect(tones('deploy@web:~/app$ ls -la')).toEqual(['success:deploy@web:~/app$'])
  expect(tones('[root@web ~]# id')).toEqual(['success:[root@web ~]#'])
  expect(tones('root@web:/etc# ')).toEqual(['success:root@web:/etc#'])
  expect(tones('$ ls')).toEqual(['success:$'])
  for (const line of [
    'bash: foo: command not found',
    "ls: cannot access '/nope': No such file or directory",
    'cat: /etc/shadow: Permission denied',
    'E: Unable to locate package foo',
  ]) expect(tones(line)).toEqual([`failure:${line}`])
  expect(tones('   Active: active (running) since Mon')).toEqual(['success:active (running)'])
  for (const line of ['# a comment', 'total 12', '0 errors found', 'mail to bob@example.com please', '$HOME is set']) {
    expect(tones(line)).toEqual([])
  }
})

it('colours only what the server left plain, and once', async () => {
  const term = new Terminal({ allowProposedApi: true, cols: 60, rows: 6, theme: { green: '#00ff00', red: '#ff0000' } })
  const host = document.createElement('div')
  document.body.appendChild(host)
  term.open(host)
  highlightShell(term)
  const live: { x?: number; width?: number; foregroundColor?: string }[] = []
  const register = term.registerDecoration.bind(term)
  vi.spyOn(term, 'registerDecoration').mockImplementation((options) => {
    const decoration = register(options)
    live.push(options)
    decoration?.onDispose(() => live.splice(live.indexOf(options), 1))
    return decoration
  })
  const write = (data: string) => new Promise<void>((done) => term.write(data, () => setTimeout(done, 20)))
  await write('me@web:~$ ')
  await write('foo')
  await write('\r\nbash: foo: command not found\r\n\x1b[32mme@web\x1b[0m:~$ ')
  expect(live.map(({ x, width, foregroundColor }) => [x, width, foregroundColor])).toEqual([
    [0, 9, '#00ff00'],
    [0, 28, '#ff0000'],
    [6, 3, '#00ff00'],
  ])
  term.dispose()
  host.remove()
})

const boxes = [
  { id: 'a', left: 0, width: 100 },
  { id: 'b', left: 104, width: 60 },
  { id: 'c', left: 168, width: 80 },
]

it('makes way for a dragged tab in both directions', () => {
  expect(planMove(boxes, 0, 20)).toEqual({ to: 0, offset: 20, slot: { left: 0, width: 100 }, shifts: {} })
  expect(planMove(boxes, 0, 40)).toMatchObject({ to: 1, slot: { left: 64 }, shifts: { b: -104 } })
  // Not past the ends of the row.
  expect(planMove(boxes, 0, 999)).toMatchObject({ to: 2, offset: 148, slot: { left: 148 }, shifts: { b: -104, c: -104 } })
  expect(planMove(boxes, 2, -999)).toMatchObject({ to: 0, offset: -168, slot: { left: 0 }, shifts: { a: 84, b: 84 } })
})

it('reorders tabs by dragging and leaves their shells alone', async () => {
  await open('web')
  await open('db')
  await open('web')
  await emit('term:out:ssh-1', 'still here\r\n')
  await act(async () => store().setActiveSession(store().sessions[0].id))
  const tab = (name: string) => [...container.querySelectorAll<HTMLElement>('[data-tab]')].find((t) => t.textContent === name)!
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return [...container.querySelectorAll('[data-tab]')].indexOf(this) * 104
  })
  const send = (target: EventTarget, type: string, clientX: number, buttons = 1) =>
    act(async () => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, buttons })))
  const terminals = [...container.querySelectorAll('.xterm')]

  // A small shake is still a click.
  await send(tab('db'), 'pointerdown', 150)
  await send(window, 'pointermove', 152)
  expect(container.querySelector('[data-drop-slot]')).toBeNull()
  await send(window, 'pointerup', 152, 0)

  await send(tab('web (2)'), 'pointerdown', 250)
  await send(window, 'pointermove', 20)
  expect(container.querySelector<HTMLElement>('[data-drop-slot]')!.style.left).toBe('0px')
  expect(tab('web').style.transform).toBe('translateX(104px)')
  expect(tabs()).toEqual(['web', 'db', 'web (2)'])
  // The browser sends the click right behind the release.
  await act(async () => {
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 20 }))
    tab('web (2)').querySelector('button')!.click()
  })
  expect(tabs()).toEqual(['web (2)', 'web', 'db'])
  expect(container.querySelector('[data-drop-slot]')).toBeNull()
  // Dropping a tab does not select it.
  expect(container.querySelector('[aria-current=true]')!.textContent).toBe('web')

  await settle()
  await send(tab('web (2)'), 'pointerdown', 50)
  await send(window, 'pointermove', 500)
  await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  await send(window, 'pointerup', 500, 0)
  expect(tabs()).toEqual(['web (2)', 'web', 'db'])
  await settle()

  // The close button does not start a drag, and closes its own tab.
  await send(tab('web').querySelector('[data-no-drag]')!, 'pointerdown', 150)
  await send(window, 'pointermove', 500)
  await send(window, 'pointerup', 500, 0)
  expect(tabs()).toEqual(['web (2)', 'web', 'db'])

  await press('Hide panel (sessions keep running)')
  await act(async () => store().setDrawerOpen(true))
  expect(tabs()).toEqual(['web (2)', 'web', 'db'])
  expect([...container.querySelectorAll('.xterm')]).toEqual(terminals)
  expect(mocked.openServerTerminal).toHaveBeenCalledTimes(3)
  expect(mocked.stopServerTerminal).not.toHaveBeenCalled()
  await press('Copy output')
  expect(vi.mocked(ClipboardSetText).mock.lastCall![0]).toContain('still here')
  vi.restoreAllMocks()
})
