import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContextInfo } from '@/lib/api'
import { useUIStore } from '@/store/ui'
import { GroupDetailsDialog } from './GroupDetailsDialog'
import { GroupEditorDialog } from './GroupEditorDialog'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const initial = useUIStore.getState()
const contexts = ['a', 'b', 'c'].map(
  (name) => ({ name, cluster: name, server: `https://${name}.test`, user: '' }) as ContextInfo,
)

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useUIStore.setState(initial, true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (node: ReactNode) => act(async () => root.render(node))
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  )!
const click = (el: HTMLElement) => act(async () => el.click())
const row = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('li')].filter((l) => l.textContent === text).at(-1)!

it('saves a group with a name and no clusters, or just one', async () => {
  const onSave = vi.fn()
  await render(
    <GroupEditorDialog
      group={{ id: 'g', name: '', contexts: [], color: 'sky' }}
      contexts={contexts}
      onCancel={vi.fn()}
      onSave={onSave}
    />,
  )
  expect(document.body.textContent).toContain('Pick at least 1')
  expect(button('Save').disabled).toBe(true)
  const name = document.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'prod')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click(button('Save'))
  expect(onSave).toHaveBeenLastCalledWith({ id: 'g', name: 'prod', contexts: [], color: 'sky' })
  await click(row('b'))
  await click(button('Save'))
  expect(onSave).toHaveBeenLastCalledWith({ id: 'g', name: 'prod', contexts: ['b'], color: 'sky' })
})

function Details() {
  const group = useUIStore((s) => s.contextGroups[0])
  const noop = () => {}
  return (
    <GroupDetailsDialog
      group={group}
      contexts={contexts}
      onConnect={noop}
      onEdit={noop}
      onDelete={noop}
      onClose={noop}
    />
  )
}

it('adds clusters to an empty group and removes them again', async () => {
  useUIStore.getState().upsertContextGroup({ id: 'g', name: 'prod', contexts: [], color: 'sky' })
  await render(<Details />)
  const members = () => useUIStore.getState().contextGroups[0].contexts
  expect(document.body.textContent).toContain('0 clusters')
  expect(button('Connect').disabled).toBe(true)

  await click(button('Add Cluster'))
  await click(row('a'))
  await click(row('b'))
  await click(button('Add 2 clusters'))
  expect(members()).toEqual(['a', 'b'])
  expect(document.body.textContent).toContain('2 clusters')
  expect(button('Connect').disabled).toBe(false)

  // Only clusters that are not members yet are offered.
  await click(button('Add Cluster'))
  const offered = document.querySelector('[aria-label="Add clusters"]')!.querySelectorAll('li')
  expect([...offered].map((l) => l.textContent)).toEqual(['c'])

  await click(button('Remove a from the group'))
  expect(members()).toEqual(['b'])
  expect(document.body.textContent).toContain('1 cluster')
})
