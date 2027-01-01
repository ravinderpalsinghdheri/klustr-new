import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { model } from '@/test/model'
import type { Server } from '@/store/servers'
import { useServerLayout, type CardId } from '@/store/serverLayout'
import { DetailCards, LayoutControls } from './DetailCards'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const web = model<Server>({ id: 'web', name: 'web', host: '10.0.0.5', port: 22, user: 'me', auth: 'key', keyPath: '', role: '', tags: [] })
const ALL: Record<CardId, React.ReactNode> = { usage: 'U', system: 'S', services: 'V', connection: 'C', history: false }
const OFFLINE = { ...ALL, usage: false, services: false }

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useServerLayout.setState({ customize: false, orders: {} })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return [...container.querySelectorAll('[data-tab]')].indexOf(this) * 124
  })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const show = (cards = ALL, serverId = 'web') =>
  act(async () =>
    root.render(
      <>
        <LayoutControls server={web} />
        <DetailCards serverId={serverId} cards={cards}>{null}</DetailCards>
      </>,
    ),
  )
const shown = () => [...container.querySelectorAll('[data-tab]')].map((c) => c.textContent).join('')
const card = (id: CardId) => container.querySelector<HTMLElement>(`[data-tab=${id}]`)!
const handle = (id: CardId) => card(id).querySelector<HTMLElement>('button')
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)
const click = (label: string) => act(async () => button(label)!.click())
const send = (target: EventTarget, type: string, clientY: number, buttons = 1) =>
  act(async () => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY, buttons })))
const drag = async (from: HTMLElement, startY: number, endY: number) => {
  await send(from, 'pointerdown', startY)
  await send(window, 'pointermove', endY)
}
const saved = () => JSON.parse(localStorage.getItem('klustr.server.layout') ?? '{}')

it('moves nothing until Customize Layout is on, and keeps the order when it is off again', async () => {
  await show()
  expect([shown(), handle('usage'), button('Reset Layout')]).toEqual(['USVC', null, undefined])
  await drag(card('usage'), 10, 400)
  expect(container.querySelector('[data-drop-slot]')).toBeNull()
  await send(window, 'pointerup', 400, 0)
  expect(shown()).toBe('USVC')

  await click('Customize Layout')
  await drag(handle('usage')!, 10, 210)
  expect(container.querySelector<HTMLElement>('[data-drop-slot]')!.style.top).toBe('248px')
  expect(card('system').style.transform).toBe('translateY(-124px)')
  await send(window, 'pointerup', 210, 0)
  expect(shown()).toBe('SVUC')
  expect(saved()).toEqual({ customize: true, orders: { web: ['system', 'history', 'services', 'usage', 'connection'] } })

  await drag(handle('connection')!, 380, 0)
  await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(shown()).toBe('SVUC')

  await click('Customize Layout')
  expect([shown(), handle('usage'), saved().customize]).toEqual(['SVUC', null, false])
})

it('keeps a layout for each server, and asks before a reset', async () => {
  useServerLayout.setState({ customize: true, orders: { web: ['connection', 'usage', 'system', 'services'], db: ['services', 'usage', 'system', 'connection'] } })
  await show(ALL, 'db')
  expect(shown()).toBe('VUSC')
  await show(ALL, 'new')
  expect(shown()).toBe('USVC')
  await show()
  expect(shown()).toBe('CUSV')
  await click('Reset Layout')
  expect(shown()).toBe('CUSV')
  await click('Reset')
  expect(shown()).toBe('USVC')
  expect(saved().orders).toEqual({ db: ['services', 'usage', 'system', 'connection'] })
})

it('moves cards with the arrow keys, around those an offline server does not show', async () => {
  useServerLayout.setState({ customize: true })
  await show(OFFLINE)
  expect(shown()).toBe('SC')
  handle('system')!.focus()
  const press = (key: string) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  await press('ArrowDown')
  expect(shown()).toBe('CS')
  expect(document.activeElement).toBe(handle('system'))
  await press('ArrowDown')
  await show()
  expect(shown()).toBe('UCVS')
})

it('restores the switch and the order after a restart, whatever was saved', async () => {
  const restart = async (value: string) => {
    localStorage.setItem('klustr.server.layout', value)
    vi.resetModules()
    const { customize, orders } = (await import('@/store/serverLayout')).useServerLayout.getState()
    return { customize, orders }
  }
  expect(await restart('{"customize":true,"orders":{"web":["connection","gone","usage"]}}')).toEqual({
    customize: true,
    orders: { web: ['connection', 'usage', 'history', 'system', 'services'] },
  })
  for (const broken of ['{', 'null', '{"customize":"yes","orders":[]}']) {
    expect(await restart(broken)).toEqual({ customize: false, orders: {} })
  }
})
