import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appearanceOf, DEFAULTS, effectiveSize, nextFontSize, useTerminalAppearance, zoomBy } from '@/store/terminalAppearance'
import { followAppearance, fontStack, zoomKey } from './terminalAppearance'
import { TerminalAppearanceControls } from './TerminalAppearanceControls'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const KEY = 'klustr.terminal.appearance'
const store = () => useTerminalAppearance.getState()
beforeEach(() => store().resetAll())
afterEach(() => document.body.replaceChildren())

it('zooms within its limits and sizes in the listed steps', () => {
  for (let i = 0; i < 20; i++) zoomBy(null, 1)
  expect(store().shared.zoom).toBe(200)
  for (let i = 0; i < 20; i++) zoomBy(null, -1)
  expect(store().shared.zoom).toBe(50)
  expect(effectiveSize({ zoom: 110, fontSize: 13 })).toBe(14.3)
  expect([nextFontSize(16, 1), nextFontSize(18, -1), nextFontSize(24, 1), nextFontSize(10, -1)]).toEqual([18, 16, 24, 10])
})

it('gives one session a size of its own', () => {
  store().setOwn('a', true)
  store().resize('a', { fontSize: 20 })
  store().resize('b', { zoom: 150 })
  expect(appearanceOf(store(), 'a')).toMatchObject({ fontSize: 20, zoom: 100 })
  expect(appearanceOf(store(), 'b')).toMatchObject({ fontSize: 12, zoom: 150 })
  store().setOwn('a', false)
  expect(appearanceOf(store(), 'a')).toMatchObject({ fontSize: 12, zoom: 150 })
})

it('saves the settings, and takes over what is valid of those saved', () => {
  store().set({ font: 'hack', cursorStyle: 'bar' })
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ font: 'hack', cursorStyle: 'bar' })
  localStorage.setItem(KEY, JSON.stringify({ zoom: 9000, font: 'fira-code', fontSize: '12', lineHeight: 1.2 }))
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
  expect(store().shared).toEqual({ ...DEFAULTS, font: 'fira-code', lineHeight: 1.2 })
  localStorage.setItem(KEY, 'broken')
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
  expect(store().shared).toEqual(DEFAULTS)
})

it('leaves the keys of the shell alone', () => {
  const key = (k: string, over = {}) => zoomKey({ key: k, ctrlKey: true, metaKey: false, altKey: false, ...over })
  expect(['+', '=', '-', '0', '_', 'c', 'v'].map((k) => key(k))).toEqual([1, 1, -1, 0, null, null, null])
  expect(key('-', { ctrlKey: false })).toBeNull()
  expect(key('-', { altKey: true })).toBeNull()
})

it('changes a terminal at once, and a hidden one when it is shown', async () => {
  const frame = () => new Promise((done) => requestAnimationFrame(done))
  const host = document.createElement('div')
  let width = 0
  Object.defineProperty(host, 'offsetWidth', { get: () => width })
  const term = { options: {}, element: document.createElement('div') } as unknown as Terminal
  const fit = vi.fn()
  const follow = followAppearance(term, host, 'a', fit)
  store().set({ font: 'hack', padding: 'comfortable' })
  await frame()
  expect(term.options).toEqual({})
  width = 800
  follow.apply()
  expect(term.options.fontFamily).toBe(fontStack(store().shared))
  expect(term.options.fontFamily).toMatch(/^"Hack", /)
  expect(term.element!.style.padding).toBe('12px 16px')
  fit.mockClear()
  const press = new KeyboardEvent('keydown', { key: '+', ctrlKey: true, cancelable: true })
  host.dispatchEvent(press)
  await frame()
  expect([press.defaultPrevented, term.options.fontSize, fit.mock.calls.length]).toEqual([true, 13.2, 1])
  host.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 100, cancelable: true }))
  await frame()
  expect(term.options.fontSize).toBe(12)
  const scroll = new WheelEvent('wheel', { deltaY: 100, cancelable: true })
  host.dispatchEvent(scroll)
  expect(scroll.defaultPrevented).toBe(false)
  store().setOwn('a', true)
  follow.dispose()
  expect(store().own).toEqual({})
  store().set({ font: 'system' })
  await frame()
  expect(term.options.fontFamily).toMatch(/^"Hack", /)
})

it('has its controls in the toolbar and gives the focus back', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const onDone = vi.fn()
  await act(async () => root.render(<TerminalAppearanceControls sessionId="a" onDone={onDone} />))
  const button = (label: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label)!
  const press = (label: string, within?: ParentNode) => act(async () => button(label, within).click())
  await press('Zoom in (Ctrl++)')
  expect(button('Reset zoom, now 110%')).toBeTruthy()
  expect(onDone).toHaveBeenCalledTimes(1)
  await press('Terminal appearance')
  const panel = document.querySelector('[data-slot=popover-content]')!
  await act(async () => panel.querySelector<HTMLElement>('[role=checkbox], input[type=checkbox]')!.click())
  await press('Increase font size', panel)
  expect(store().own.a).toEqual({ zoom: 110, fontSize: 13 })
  await press('Underline', panel)
  await press('Off', panel)
  expect(store().shared).toMatchObject({ cursorStyle: 'underline', cursorBlink: false, fontSize: 12 })
  await press('Reset all appearance settings', panel)
  expect([store().shared, store().own]).toEqual([DEFAULTS, {}])
  await act(async () => root.unmount())
})
