import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { shellApi } from '@/features/shell/api'
import { useServersStore } from '@/store/servers'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TerminalButton } from '@/features/terminal/TerminalButton'
import { useTerminalStore } from '@/store/terminals'
import { ServersStatusBar, SessionsButton } from './ServersApp'

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (data: unknown) => void>() }))
vi.mock('@/lib/runtime', async (original) => ({
  ...(await original<object>()),
  EventsOn: (name: string, listener: (data: unknown) => void) => {
    listeners.set(name, listener)
    return () => listeners.delete(name)
  },
}))
vi.mock('@/features/shell/api', () => ({ shellApi: { countActiveSessions: vi.fn(), openWindow: vi.fn() } }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it('counts the connected SSH sessions of the panel and of Dedicated Shell', async () => {
  vi.mocked(shellApi.countActiveSessions).mockResolvedValue(1)
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(<ServersStatusBar />))
  const shown = () => container.textContent!.match(/SSH Sessions: \d+ Active$/)?.[0]
  expect(shown()).toBe('SSH Sessions: 1 Active')

  const store = useServersStore.getState()
  act(() => store.openSession('web'))
  const id = useServersStore.getState().sessions[0].id
  expect(shown()).toBe('SSH Sessions: 1 Active')
  act(() => store.setSessionState(id, 'connected'))
  expect(shown()).toBe('SSH Sessions: 2 Active')
  act(() => listeners.get('shell:active')!(3))
  expect(shown()).toBe('SSH Sessions: 4 Active')
  act(() => store.setSessionState(id, 'disconnected'))
  expect(shown()).toBe('SSH Sessions: 3 Active')
  act(() => listeners.get('shell:active')!(0))
  act(() => store.closeSession(id))
  expect(shown()).toBe('SSH Sessions: 0 Active')

  act(() => root.unmount())
  expect(listeners.size).toBe(0)
})

it('names the button after what its workspace opens', async () => {
  useServersStore.setState({ sessions: [], activeSessionId: null, drawerOpen: false })
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(<TooltipProvider><SessionsButton /><TerminalButton /></TooltipProvider>))
  const [sessions, terminal] = container.querySelectorAll('button')
  expect([sessions.textContent, terminal.textContent]).toEqual(['SSH Sessions Open', 'Terminal'])

  act(() => useServersStore.getState().openSession('web'))
  expect([sessions.textContent, terminal.textContent]).toEqual(['SSH Sessions Open: 1', 'Terminal'])
  // It hides and shows the panel; the session stays.
  act(() => sessions.click())
  expect(useServersStore.getState()).toMatchObject({ drawerOpen: false, sessions: [{ serverId: 'web' }] })
  act(() => sessions.click())
  expect(useServersStore.getState().drawerOpen).toBe(true)
  act(() => terminal.click())
  expect(useTerminalStore.getState().drawerOpen).toBe(true)
  act(() => root.unmount())
})
