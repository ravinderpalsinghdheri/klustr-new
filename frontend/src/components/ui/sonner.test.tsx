import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster } from './sonner'

let root: Root
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.useFakeTimers()
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root.render(<Toaster position="bottom-right" />))
})
afterEach(async () => {
  await act(async () => {
    toast.dismiss()
    vi.runAllTimers()
  })
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')]
const close = (el: Element) => el.querySelector<HTMLButtonElement>('[aria-label="Dismiss notification"]')

it.each(['success', 'error', 'warning', 'info'] as const)('closes a %s notification, and does nothing else', async (kind) => {
  const action = vi.fn()
  toast[kind]('Copied "10.0.0.1"', { action: { label: 'Retry', onClick: action } })
  await wait(50)
  expect(toasts()).toHaveLength(1)
  await act(async () => close(toasts()[0])!.click())
  await wait(300)
  expect(toasts()).toHaveLength(0)
  expect(action).not.toHaveBeenCalled()
})

it('still closes a notification on its own', async () => {
  toast.success('Copied')
  await wait(50)
  expect(close(toasts()[0])).not.toBeNull()
  await wait(3000)
  expect(toasts()).toHaveLength(1)
  await wait(1500)
  await wait(300)
  expect(toasts()).toHaveLength(0)
})
