import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContextInfo } from '@/lib/api'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const mocks = vi.hoisted(() => ({
  pickKubeconfigFile: vi.fn(),
  inspectKubeconfig: vi.fn(),
  addCluster: vi.fn(),
  renameContext: vi.fn(),
  removeCluster: vi.fn(),
  testConnection: vi.fn(),
  testKubeconfig: vi.fn(),
  testReachability: vi.fn(),
  testKubeconfigReachability: vi.fn(),
  replaceKubeconfig: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: mocks }))
vi.mock('@/lib/monaco', () => ({
  Editor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Kubeconfig YAML" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  configurable: true,
  value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
})
const { AddClusterDialog } = await import('./AddClusterDialog')
const { EditClusterDialog } = await import('./EditClusterDialog')
const { useUIStore } = await import('@/store/ui')
const initial = useUIStore.getState()

const context = (name: string, added = true): ContextInfo => ({
  name,
  added,
  replaces: '',
  cluster: 'kubernetes',
  server: `https://${name}.test`,
  user: 'admin',
  namespace: '',
  execCommand: '',
  awsExec: false,
  awsVaultExec: false,
  awsProfileHint: '',
})
const candidate = (name: string, extra = {}) => ({
  name,
  cluster: 'kubernetes',
  server: `https://${name}.test`,
  user: 'admin',
  suggestedName: name,
  execCommand: '',
  insecure: false,
  problem: '',
  ...extra,
})

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const onClose = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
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

const render = (node: ReactNode) =>
  act(async () =>
    root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>),
  )

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text)
  if (found.length === 0) throw new Error(`no button "${text}"`)
  return found[found.length - 1]
}
// TanStack Query reports results from a timer, so one has to pass.
const click = (text: string) =>
  act(async () => {
    button(text).click()
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
const field = (label: string) =>
  [...document.querySelectorAll('label')]
    .find((l) => l.textContent?.startsWith(label))!
    .querySelector('input')!
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('adds a picked file with its tags', async () => {
  mocks.pickKubeconfigFile.mockResolvedValue('/k/kubeconfig.yaml')
  mocks.inspectKubeconfig.mockResolvedValue({
    currentContext: 'b',
    contexts: [candidate('a', { problem: 'no user' }), candidate('b', { suggestedName: 'b-2' })],
  })
  mocks.addCluster.mockResolvedValue({ contextName: 'b-2', version: 'v1.31.0' })
  await render(<AddClusterDialog onClose={onClose} />)
  expect(button('Add Cluster').disabled).toBe(true)

  await click('Browse…')
  expect(mocks.inspectKubeconfig.mock.calls[0][0]).toEqual({ path: '/k/kubeconfig.yaml', content: '' })
  expect(document.body.textContent).toContain('no user')
  expect(field('Context name').value).toBe('b-2')

  await click('Production')
  await click('Add Cluster')
  expect(mocks.addCluster).toHaveBeenCalledWith({ path: '/k/kubeconfig.yaml', content: '' }, 'b', 'b-2')
  expect(useUIStore.getState().contextTags).toEqual({ 'b-2': ['prod'] })
  expect(onClose).toHaveBeenCalled()
})

it('keeps the dialog open and stores nothing when the connection check fails', async () => {
  mocks.pickKubeconfigFile.mockResolvedValue('/k/config')
  mocks.inspectKubeconfig.mockResolvedValue({
    currentContext: '',
    contexts: [candidate('a', { execCommand: 'aws eks get-token' })],
  })
  mocks.addCluster.mockRejectedValue('could not connect to the API server')
  await render(<AddClusterDialog onClose={onClose} />)
  await click('Browse…')
  expect(document.body.textContent).toContain('aws eks get-token')
  await click('Add Cluster')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('could not connect')
  expect(useUIStore.getState().contextTags).toEqual({})
  expect(onClose).not.toHaveBeenCalled()
})

it('renames an added cluster and carries its tags over', async () => {
  useUIStore.setState({ contextTags: { a: ['dev'] } })
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  await type(field('Context name'), 'lab')
  await click('Save')
  expect(mocks.renameContext).toHaveBeenCalledWith('a', 'lab')
  expect(useUIStore.getState().contextTags).toEqual({ lab: ['dev'] })
  expect(onClose).toHaveBeenCalled()
})

it('renames a connected cluster and its terminals, but not over unsaved YAML', async () => {
  const { useTerminalStore } = await import('@/store/terminals')
  useTerminalStore.getState().openTab('a')
  useUIStore.setState({ selectedContext: 'a', detailDirty: true })
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  expect(field('Context name').disabled).toBe(true)
  await act(async () => useUIStore.setState({ detailDirty: false }))
  expect(document.body.textContent).toContain('reconnects the cluster')
  await type(field('Context name'), 'lab')
  await click('Save')
  expect(mocks.renameContext).toHaveBeenCalledWith('a', 'lab')
  expect(useUIStore.getState().selectedContext).toBe('lab')
  expect(useTerminalStore.getState().tabs.map((t) => t.contextName)).toEqual(['lab'])
  expect(onClose).toHaveBeenCalled()
})

it('changes nothing when the rename is refused', async () => {
  useUIStore.setState({ contextTags: { a: ['dev'] } })
  mocks.renameContext.mockRejectedValue('a context named "b" already exists')
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  await type(field('Context name'), 'b')
  await click('Save')
  expect(document.body.textContent).toContain('already exists')
  expect(useUIStore.getState().contextTags).toEqual({ a: ['dev'] })
  expect(onClose).not.toHaveBeenCalled()
})

it('renames and replaces a context from the user kubeconfig, but does not remove it', async () => {
  await render(<EditClusterDialog context={context('a', false)} onClose={onClose} />)
  expect(document.body.textContent).toContain('your own kubeconfig file is not modified')
  expect(document.body.textContent).not.toContain('Remove')
  expect(button('Replace Kubeconfig').disabled).toBe(false)
  await click('Staging')
  await type(field('Context name'), 'lab')
  await click('Save')
  expect(mocks.renameContext).toHaveBeenCalledWith('a', 'lab')
  expect(useUIStore.getState().contextTags).toEqual({ lab: ['staging'] })
})

it('reconnects a connected cluster whose kubeconfig is replaced, even if the rename fails', async () => {
  useUIStore.setState({ selectedContext: 'a', detailDirty: true })
  mocks.pickKubeconfigFile.mockResolvedValue('/k/new')
  mocks.inspectKubeconfig.mockResolvedValue({ currentContext: '', contexts: [candidate('x')] })
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  expect(button('Replace Kubeconfig').disabled).toBe(true)
  await act(async () => useUIStore.setState({ detailDirty: false }))
  await click('Replace Kubeconfig')
  await click('Browse…')
  mocks.replaceKubeconfig.mockRejectedValueOnce('rejected the credentials')
  await click('Save')
  expect(useUIStore.getState().contextSessions).toEqual({})

  await type(field('Context name'), 'taken')
  mocks.renameContext.mockRejectedValueOnce('already exists')
  await click('Save')
  expect(useUIStore.getState().contextSessions).toEqual({ a: 1 })
  expect(onClose).not.toHaveBeenCalled()

  await type(field('Context name'), 'a')
  await click('Save')
  expect(useUIStore.getState()).toMatchObject({ selectedContext: 'a', contextSessions: { a: 2 } })
  expect(onClose).toHaveBeenCalled()
})

it('hands the settings back to the original context when its stand-in is removed', async () => {
  useUIStore.setState({ contextTags: { lab: ['dev'] } })
  await render(
    <EditClusterDialog context={{ ...context('lab'), replaces: 'a' }} onClose={onClose} />,
  )
  await click('Remove')
  expect(document.body.textContent).toContain('"a" from your own kubeconfig shows again')
  await click('Remove')
  expect(mocks.removeCluster).toHaveBeenCalledWith('lab')
  expect(useUIStore.getState().contextTags).toEqual({ a: ['dev'] })
})

it('tests the TCP port of a cluster, as often as asked', async () => {
  const onTested = vi.fn()
  const status = () => document.querySelector('[role=status]')!
  mocks.testReachability.mockResolvedValueOnce({ status: 'connected', version: '', message: 'ok', detail: '' })
  await render(
    <EditClusterDialog context={context('a')} onTested={onTested} onClose={onClose} />,
  )
  expect(mocks.testReachability).not.toHaveBeenCalled()
  await click('Test connection')
  expect(mocks.testReachability).toHaveBeenCalledWith('a')
  expect(status().querySelector('span')).toMatchObject({ textContent: 'Connected' })
  expect(onTested).toHaveBeenCalledTimes(1)

  mocks.testReachability.mockResolvedValueOnce({ status: 'disconnected', version: '', message: 'refused', detail: 'dial tcp' })
  await click('Test connection')
  expect(status().querySelector('span')).toMatchObject({ textContent: 'Not Connected' })
  expect(status().querySelector('span')!.className).toContain('text-destructive')
  expect(status().textContent).toContain('refused')
  expect(mocks.testConnection).not.toHaveBeenCalled()
})

it('tests the server of a replacement kubeconfig before it is saved', async () => {
  mocks.pickKubeconfigFile.mockResolvedValue('/k/new')
  mocks.inspectKubeconfig.mockResolvedValue({ currentContext: '', contexts: [candidate('x')] })
  mocks.testKubeconfigReachability.mockResolvedValue({ status: 'connected', version: '', message: 'ok', detail: '' })
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  await click('Replace Kubeconfig')
  await click('Browse…')
  await click('Test connection')
  expect(mocks.testKubeconfigReachability).toHaveBeenCalledWith({ path: '/k/new', content: '' }, 'x')
  expect(mocks.testReachability).not.toHaveBeenCalled()
})

it('tests a pasted kubeconfig before it is added', async () => {
  mocks.inspectKubeconfig.mockResolvedValue({ currentContext: '', contexts: [candidate('a')] })
  mocks.testKubeconfig.mockResolvedValue({ status: 'disconnected', version: '', message: 'Check the VPN', detail: '' })
  await render(<AddClusterDialog onClose={onClose} />)
  await click('Paste content')
  await type(document.querySelector('textarea')!, 'kind: Config')
  await click('Validate')
  await click('Test connection')
  expect(mocks.testKubeconfig).toHaveBeenCalledWith({ path: '', content: 'kind: Config' }, 'a')
  expect(document.body.textContent).toContain('Disconnected')
  expect(mocks.addCluster).not.toHaveBeenCalled()

  // Another kubeconfig must not keep the previous result.
  await type(document.querySelector('textarea')!, 'kind: Config2')
  expect(document.body.textContent).not.toContain('Disconnected')
  expect(button('Add Cluster').disabled).toBe(true)
})

it('drops the pasted text once a file is picked, and keeps it if picking is cancelled', async () => {
  mocks.inspectKubeconfig.mockResolvedValue({ currentContext: '', contexts: [candidate('a')] })
  await render(<AddClusterDialog onClose={onClose} />)
  await click('Paste content')
  await type(document.querySelector('textarea')!, 'kind: Config')
  mocks.pickKubeconfigFile.mockResolvedValueOnce('')
  await click('Browse…')
  expect(document.querySelector('textarea')!.value).toBe('kind: Config')
  mocks.pickKubeconfigFile.mockResolvedValueOnce('/k/file')
  await click('Browse…')
  expect(document.querySelector('textarea')).toBeNull()
  await click('Add Cluster')
  expect(mocks.addCluster.mock.calls[0][0]).toEqual({ path: '/k/file', content: '' })
})

it('replaces the kubeconfig of an existing cluster', async () => {
  mocks.pickKubeconfigFile.mockResolvedValue('/k/new')
  mocks.inspectKubeconfig.mockResolvedValue({ currentContext: '', contexts: [candidate('x')] })
  mocks.replaceKubeconfig.mockRejectedValueOnce('rejected the credentials')
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  await click('Replace Kubeconfig')
  expect(button('Save').disabled).toBe(true)
  await click('Browse…')
  expect(mocks.inspectKubeconfig).toHaveBeenCalledWith({ path: '/k/new', content: '' }, 'a')
  await click('Save')
  expect(document.body.textContent).toContain('rejected the credentials')
  expect(onClose).not.toHaveBeenCalled()
  await click('Save')
  expect(mocks.replaceKubeconfig).toHaveBeenLastCalledWith('a', { path: '/k/new', content: '' }, 'x')
  expect(mocks.addCluster).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalled()
})

it('removes an added cluster after confirming', async () => {
  useUIStore.setState({ contextTags: { a: ['dev'] }, defaultContext: 'a' })
  await render(<EditClusterDialog context={context('a')} onClose={onClose} />)
  await click('Remove')
  expect(mocks.removeCluster).not.toHaveBeenCalled()
  await click('Remove')
  expect(mocks.removeCluster).toHaveBeenCalledWith('a')
  expect(useUIStore.getState()).toMatchObject({ contextTags: {}, defaultContext: null })
})
