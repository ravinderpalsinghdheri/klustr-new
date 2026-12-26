import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClipboardGetText, ClipboardSetText } from '@/lib/runtime'
import { shellApi, type ShellInfo } from './api'
import { needOf, noteFor } from './state'
import { ShellApp } from './ShellApp'
import { useShellStore } from './store'
// Loaded up front: the lazy import is slow on a busy machine.
import './TerminalPane'

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (data: unknown) => void>() }))
vi.mock('@/lib/runtime', () => ({
  EventsOn: (name: string, callback: (data: unknown) => void) => {
    listeners.set(name, callback)
    return () => listeners.delete(name)
  },
  ClipboardSetText: vi.fn().mockResolvedValue(true),
  ClipboardGetText: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { listLocalSSHKeys: () => Promise.resolve([]) } }))
vi.mock('./api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { shellApi: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn()) }) }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
const mocked = shellApi as unknown as Record<string, ReturnType<typeof vi.fn>>

const info = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id, name: 'web', host: '10.0.0.1', port: 22, user: 'me', auth: 'agent', state: 'disconnected',
    problem: '', needs: '', hostKey: { type: '', fingerprint: '' }, wasConnected: false, lastCheckAt: '',
    latencyMillis: -1, autoReconnect: false, attempt: 0, maxAttempts: 6, nextAttemptAt: '', ...over,
  }) as ShellInfo

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  listeners.clear()
  localStorage.clear()
  useShellStore.setState({ tabs: [], activeId: null })
  for (const name of [
    'closeWindow', 'toggleFullscreen', 'connect', 'disconnect', 'close', 'send', 'resize', 'setSecret', 'trustHostKey', 'setAutoReconnect',
  ]) {
    mocked[name].mockReset().mockResolvedValue(undefined)
  }
  mocked.listSavedServers.mockReset().mockResolvedValue([])
  mocked.openSession.mockReset()
  mocked.openSavedSession.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))))
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await settle()
  expect(ok()).toBe(true)
}
const render = async () => {
  await act(async () => root.render(<ShellApp />))
  await settle()
}
const dialog = () => document.querySelector<HTMLElement>('[role=dialog], [role=alertdialog]')
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!
const press = async (label: string, within?: ParentNode) => {
  await act(async () => button(label, within).click())
  await settle()
}
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const emit = async (name: string, data: unknown) => {
  await act(async () => listeners.get(name)?.(data))
  await settle()
}
const bar = () => container.querySelector<HTMLElement>('[aria-label="SSH connection"]')!
const status = () => bar().querySelector('[role=status]')!.textContent
const openWith = async (...infos: ShellInfo[]) => {
  infos.forEach((i) => useShellStore.getState().add(i))
  await render()
  await press('Cancel', dialog()!)
  await until(() => mocked.connect.mock.calls.length === infos.length)
}

it('connects to a server entered by hand', async () => {
  mocked.openSession.mockResolvedValue(info('a'))
  await render()
  const inputs = [...dialog()!.querySelectorAll('input')]
  expect(button('Connect', dialog()!).disabled).toBe(true)
  await type(inputs[0], '10.0.0.1')
  await type(inputs[1], 'me')
  await type(inputs[2], '2200')
  const auth = [...dialog()!.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Sign in with'))!
  await act(async () => auth.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await settle()
  const password = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')].find((o) => o.textContent === 'Password')!
  await act(async () => password.click())
  await settle()
  await type(dialog()!.querySelector('input[type=password]')!, 'pw')
  await press('Connect', dialog()!)
  const [server, secret, auto] = mocked.openSession.mock.lastCall!
  expect(server).toMatchObject({ id: '', host: '10.0.0.1', user: 'me', port: 2200, auth: 'password' })
  expect([secret, auto]).toEqual(['pw', false])
  await until(() => mocked.connect.mock.calls.length === 1)
  expect(dialog()).toBeNull()
})

it('opens a saved server by its id alone', async () => {
  mocked.listSavedServers.mockResolvedValue([
    { id: 's1', name: 'web', host: '10.0.0.1', port: 2222, user: 'me', auth: 'agent', keyPath: '', role: '', tags: [] },
  ])
  mocked.openSavedSession.mockResolvedValue(info('a'))
  await render()
  const pick = button('Server: Enter a server')
  await act(async () => pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await settle()
  const web = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')].find((o) => o.textContent!.includes('web'))!
  await act(async () => web.click())
  await settle()
  expect(dialog()!.textContent).toContain('me@10.0.0.1:2222')
  await press('Connect', dialog()!)
  await until(() => mocked.connect.mock.calls.length === 1)
  expect(mocked.openSavedSession.mock.calls).toEqual([['s1', false]])
  expect(mocked.resize.mock.lastCall![0]).toBe('a')
})

it('shows the state, the last check and the response time', async () => {
  await openWith(info('a'))
  await emit('shell:state', info('a', { state: 'connected', lastCheckAt: '2026-01-01T00:00:00Z', latencyMillis: 12 }))
  expect(status()).toBe('Connected')
  expect(bar().textContent).toMatch(/Last check.*Response12 ms/)
  await emit('shell:state', info('a', { state: 'checking' }))
  expect(status()).toBe('Checking')

  await emit('shell:state', info('a', { state: 'lost', problem: 'gone', wasConnected: true }))
  expect(status()).toBe('Connection Lost')
  expect(button('Disconnect', bar()).disabled).toBe(true)
  await press('Reconnect', bar())
  expect(mocked.connect).toHaveBeenCalledTimes(2)

  await emit('shell:state', info('a', { state: 'reconnecting', attempt: 2, wasConnected: true }))
  expect(status()).toBe('Reconnecting (2 of 6)')
  await press('Cancel', bar())
  expect(mocked.disconnect.mock.calls).toEqual([['a']])

  await emit('shell:state', info('a', { state: 'failed', problem: 'x', wasConnected: true }))
  expect(status()).toBe('Reconnection Failed')
})

it('keeps the output over a reconnection and types nothing by itself', async () => {
  await openWith(info('a'))
  await emit('shell:state', info('a', { state: 'connected' }))
  await emit('shell:out:a', 'before\r\n')
  await emit('shell:state', info('a', { state: 'lost', problem: 'gone', wasConnected: true }))
  await emit('shell:state', info('a', { state: 'connected', wasConnected: true }))
  await emit('shell:out:a', 'after\r\n')
  await press('Copy output')
  expect(vi.mocked(ClipboardSetText).mock.lastCall![0]).toMatch(/before[\s\S]*connection lost: gone[\s\S]*after/)
  expect(mocked.send).not.toHaveBeenCalled()
})

it('pastes with Ctrl+V and interrupts with Ctrl+C', async () => {
  await openWith(info('a'))
  vi.mocked(ClipboardGetText).mockResolvedValue('uptime')
  const input = container.querySelector('textarea')!
  const press = async (key: string, keyCode: number) => {
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, ctrlKey: true, bubbles: true, cancelable: true })),
    )
    await settle()
  }
  await press('v', 86)
  await press('c', 67)
  expect(mocked.send.mock.calls).toEqual([['a', 'uptime'], ['a', '\x03']])
})

it('remembers auto-reconnect for the next session', async () => {
  await openWith(info('a'))
  await act(async () => bar().querySelector<HTMLElement>('input, [role=checkbox]')!.click())
  expect(mocked.setAutoReconnect.mock.calls).toEqual([['a', true]])
  expect(localStorage.getItem('klustr.shell.autoReconnect')).toBe('true')
})

it('asks before closing a connected session, not a finished one', async () => {
  await openWith(info('a'), info('b'))
  expect(container.textContent).toContain('web (2)')
  await emit('shell:state', info('a', { state: 'connected' }))
  await act(async () => container.querySelectorAll<HTMLElement>('[aria-label="Close session"]')[1].click())
  await settle()
  expect(mocked.close.mock.calls).toEqual([['b']])
  await press('Close session', container)
  expect(mocked.close).toHaveBeenCalledTimes(1)
  await press('Close session', dialog()!)
  expect(mocked.close.mock.lastCall).toEqual(['a'])
  expect(container.textContent).toContain('No SSH sessions open.')
})

it('confirms closing the window', async () => {
  await openWith(info('a'))
  await emit('shell:state', info('a', { state: 'connected' }))
  await emit('shell:confirm-close', 1)
  expect(dialog()!.textContent).toContain('disconnect 1 session.')
  expect(mocked.closeWindow).not.toHaveBeenCalled()
  await press('Close window', dialog()!)
  expect(mocked.closeWindow).toHaveBeenCalledTimes(1)
})

it('asks for a password and for an unknown host key', async () => {
  await openWith(info('a'))
  await emit('shell:state', info('a', { state: 'failed', problem: 'Enter the password', needs: 'password' }))
  await type(dialog()!.querySelector('input')!, 'pw')
  await press('Connect', dialog()!)
  expect(mocked.setSecret.mock.calls).toEqual([['a', 'pw']])
  expect(mocked.connect).toHaveBeenCalledTimes(2)

  await emit('shell:state', info('a', { state: 'failed', hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:x' } }))
  expect(dialog()!.textContent).toContain('SHA256:x')
  await press('Trust and connect', dialog()!)
  expect(mocked.trustHostKey.mock.calls).toEqual([['a', 'SHA256:x']])
})

it('uses F11 for the full screen', async () => {
  await openWith(info('a'))
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11' })))
  expect(mocked.toggleFullscreen).toHaveBeenCalledTimes(1)
})

it('does not let a changed host key be confirmed', () => {
  expect(needOf(info('a', { state: 'failed', problem: 'not the one on record' }))).toBeNull()
})

it('tells the terminal of a change once', () => {
  const on = info('a', { state: 'connected' })
  expect(noteFor(on, info('a', { state: 'checking' }))).toBeNull()
  expect(noteFor(on, info('a', { state: 'lost', problem: 'gone' }))).toContain('connection lost: gone')
  const waiting = info('a', { state: 'reconnecting', attempt: 1, nextAttemptAt: 'soon' })
  const trying = { ...waiting, nextAttemptAt: '' }
  expect(noteFor(on, waiting)).toBeNull()
  expect(noteFor(waiting, trying)).toContain('attempt 1 of 6')
  expect(noteFor(trying, trying)).toBeNull()
})

it('moves tabs and goes to the neighbour of a closed one', () => {
  const s = useShellStore.getState()
  ;['a', 'b', 'c'].forEach((id) => s.add(info(id)))
  s.move('c', 0)
  expect(useShellStore.getState().tabs.map((t) => t.info.id)).toEqual(['c', 'a', 'b'])
  s.remove('c')
  expect(useShellStore.getState().activeId).toBe('a')
})
