import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import * as runtime from '@/lib/runtime'
import { useSSHKeysStore } from '@/store/sshKeys'
import { useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { model } from '@/test/model'
import { KeysView } from '../KeysView'
import { filterCredentials, filterServers, type Credential } from './credentials'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return { api: new Proxy(calls, { get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])) }) }
})
const listeners = new Map<string, Set<() => void>>()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const initial = useServersStore.getState()
const ui = useUIStore.getState()
const server = (id: string, over: Partial<Server> = {}) =>
  model<Server>({ id, name: id, host: `${id}.test`, port: 22, user: 'root', auth: 'password', keyPath: '', role: '', tags: [], ...over })
const online = model<ServerStatus>({ state: 'online', platform: 'linux', hostKey: { type: '', fingerprint: '' }, disks: [], failed: [] })
const credential = (name: string, over: Partial<Credential> = {}): Credential => ({
  id: `SHA256:${name}`, name, path: `/keys/${name}`, type: 'ssh-ed25519', fingerprint: `SHA256:${name}`, comment: '',
  publicKey: `ssh-ed25519 AAAA ${name}`, inAgent: false, added: true, missing: false, encrypted: false, bits: 0, exposed: false,
  hardware: false, certPath: '', certificate: null as unknown as Credential['certificate'], serverIds: [], ...over,
})
const work = credential('Work-Key', { serverIds: ['web', 'db'] })
const found = credential('id_rsa', { name: '', path: '/home/me/.ssh/id_rsa', type: 'ssh-rsa', bits: 4096, added: false, exposed: true })
const web = server('web', { auth: 'key', keyPath: '/keys/Work-Key' })
const db = server('db', { auth: 'key', keyPath: '/keys/Work-Key' })
const old = server('old')
const hostKey = {
  serverId: 'web', host: 'web.test:22', status: 'verified', keys: [{ type: 'ssh-ed25519', fingerprint: 'SHA256:host' }], own: true,
  firstSeen: '', lastVerified: '2026-12-29T10:00:00Z', offered: { type: '', fingerprint: '' },
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  useSSHKeysStore.setState({ credentials: null, error: '' })
  listeners.clear()
  vi.spyOn(runtime, 'EventsOn').mockImplementation((name, tell) => {
    const all = listeners.get(name) ?? new Set()
    listeners.set(name, all.add(tell as () => void))
    return () => all.delete(tell as () => void)
  })
  useUIStore.setState(ui, true)
  useServersStore.setState(initial, true)
  useServersStore.setState({ servers: [web, db, old], status: { web: online, db: online, old: online } })
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  mocked.listLocalSSHKeys.mockResolvedValue([work, found])
  mocked.listServers.mockResolvedValue([web, db, old])
  mocked.listServerHostKeys.mockResolvedValue([hostKey])
  mocked.checkServer.mockResolvedValue(online)
  mocked.newSSHKeyDestination.mockImplementation(async (name: string) =>
    name === 'Taken' ? { path: '/home/me/.ssh/taken', problem: '/home/me/.ssh/taken already exists; choose another name' } : { path: `/home/me/.ssh/${name.toLowerCase().replace('-', '_')}`, problem: '' },
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = () =>
  act(async () => root.render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><KeysView /></TooltipProvider></QueryClientProvider>))
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!
const button = (label: string) =>
  [...(dialog() ?? document).querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!
const click = (el: HTMLElement) => act(async () => el.click())
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const field = (label: string) => [...dialog().querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.querySelector('input')!
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))))
const table = () => document.querySelector('table')!.textContent!
const cards = () => [...document.querySelectorAll<HTMLElement>('[aria-label=Credentials] > li')]

it('shows the credentials as cards and the servers of the chosen one', async () => {
  await render()
  expect(container.querySelector('header')!.textContent).toContain('Keys and Access2 credentials, 3 servers')
  expect(cards().map((c) => c.textContent)).toEqual(['Work-Keyssh-ed255192 servers', 'id_rsassh-rsaNot usedReadable by others'])
  expect(document.querySelector('h2')!.textContent).toBe('Servers using Work-Key')
  expect(table()).toContain('webrootWork-KeySHA256:hostVerified')
  expect(table()).not.toContain('old')
  await click(button('Show All'))
  expect(table()).toContain('oldrootPassword')
  await click(cards()[1].querySelector('button')!)
  expect(document.querySelector('h2')!.textContent).toBe('Servers using id_rsa')
  expect(table()).toContain('No server signs in with it.')
  expect(container.textContent).toContain('chmod 600 /home/me/.ssh/id_rsa')
  expect(button('Remove Key').disabled).toBe(false)
  const copy = vi.spyOn(runtime, 'ClipboardSetText').mockResolvedValue(undefined as never)
  await click(button('Copy the public key of Work-Key'))
  expect(copy).toHaveBeenCalledWith('ssh-ed25519 AAAA Work-Key')
  await click(button('List View'))
  expect(localStorage.getItem('klustr.keys.layout')).toBe('list')
})

it('searches keys and servers', () => {
  const all = [work, found]
  const servers = [web, db, old]
  expect(filterCredentials(all, servers, 'RSA')).toEqual([found])
  expect(filterCredentials(all, servers, 'web')).toEqual([work])
  expect(filterCredentials(all, servers, 'old')).toEqual([])
  expect(filterServers(servers, work, 'work-key')).toEqual([web, db])
  expect(filterServers(servers, work, 'web')).toEqual([web])
  expect(filterServers(servers, null, 'old')).toEqual([old])
})

it('makes a key and goes on to the servers with it', async () => {
  await render()
  await click(button('Add Credential'))
  expect([...dialog().querySelectorAll('nav button')].map((b) => b.textContent)).toEqual([
    'SSH KeyCreate one or use a file', 'CertificateSigned SSH certificate', 'Windows HelloWindows only', 'FIDO2Hardware security key',
  ])
  expect(button('Generate New').getAttribute('aria-pressed')).toBe('true')
  await type(field('Key Name'), 'Taken')
  await settle()
  expect(dialog().textContent).toContain('already exists')
  expect(button('Generate Key').disabled).toBe(true)
  await type(field('Key Name'), 'Production-Key')
  await settle()
  expect(dialog().textContent).toContain('Saved as /home/me/.ssh/production_key')
  const secret = field('Passphrase')
  expect(secret.type).toBe('password')
  await type(secret, 'a phrase')
  await click(button('Show passphrase'))
  expect(field('Passphrase').type).toBe('text')
  mocked.generateSSHKey.mockRejectedValueOnce('disk full')
  await click(button('Generate Key'))
  expect(dialog().textContent).toContain('disk full')
  const made = credential('Production-Key')
  mocked.generateSSHKey.mockResolvedValue(made)
  mocked.listLocalSSHKeys.mockResolvedValue([work, found, made])
  await click(button('Generate Key'))
  expect(mocked.generateSSHKey).toHaveBeenLastCalledWith('Production-Key', 'ed25519', 'a phrase')
  expect(dialog().textContent).toContain('SHA256:Production-Key')
  expect(dialog().textContent).toContain('ssh-ed25519 AAAA Production-Key')
  expect(dialog().textContent).not.toContain('a phrase')
  await click(button('Add to Servers'))
  expect(dialog().textContent).toContain('Add Production-Key to servers')
})

it('adds a key file and a certificate', async () => {
  await render()
  await click(button('Add Credential'))
  await click(button('Use Existing File'))
  expect(dialog().textContent).toContain('The name shown in Nemesis. Your file is not changed.')
  mocked.pickPrivateKeyFile.mockResolvedValue('/keys/prod')
  mocked.inspectSSHKey.mockResolvedValue(credential('prod', { exposed: true, encrypted: true }))
  await click(button('Browse for the private key file'))
  await settle()
  expect(dialog().textContent).toContain('SHA256:prod')
  expect(dialog().textContent).toContain('Other users of this computer can read this key file.')
  await type(field('Key Name'), 'Prod')
  await click(button('Add Key'))
  expect(mocked.addLocalSSHKey).toHaveBeenCalledWith('Prod', '/keys/prod', '')
  expect(dialog()).toBeNull()

  await click(button('Add Credential'))
  await click([...dialog().querySelectorAll<HTMLElement>('nav button')][1])
  const certificate = {
    status: 'expired', problem: 'the certificate expired on 2026-12-01T00:00:00Z', keyId: 'me@work', serial: '7', principals: ['root', 'deploy'],
    validFrom: '', validTo: '2026-12-01T00:00:00Z', caType: 'ssh-ed25519', caFingerprint: 'SHA256:ca',
  }
  mocked.inspectSSHKey.mockResolvedValue(credential('id', { id: 'cert:/k/id-cert.pub', certPath: '/k/id-cert.pub', certificate }))
  await type(field('Certificate File'), '/k/id-cert.pub')
  // The key next to it is the usual one.
  expect(field('Private Key File').value).toBe('/k/id')
  await settle()
  for (const text of ['Expired', 'me@work', 'root, deploy', 'SHA256:ca']) expect(dialog().textContent).toContain(text)
  await click(button('Add Certificate'))
  expect(mocked.addSSHCertificate).toHaveBeenCalledWith('', '/k/id-cert.pub', '/k/id', '')
})

it('says plainly what Windows Hello and FIDO2 cannot do here', async () => {
  mocked.localSSHKeySupport.mockResolvedValue({ os: 'linux', agent: true, securityKeys: 0 })
  await render()
  await click(button('Add Credential'))
  const categories = [...dialog().querySelectorAll<HTMLElement>('nav button')]
  await click(categories[2])
  expect(dialog().textContent).toContain('Not available on this system')
  await click(categories[3])
  expect(dialog().textContent).toContain('None plugged in')
  expect(dialog().querySelector('input, button[type=submit]')).toBeNull()
})

it('shows the changes first, and what each server answered', async () => {
  useServersStore.setState({ groups: [{ id: 'g', name: 'Production', description: '', environment: '', icon: '', serverIds: ['web', 'old'] }] })
  await render()
  await click(cards()[1].querySelector('button')!)
  await click(button('Add to Servers'))
  await click(button('Production 2'))
  await click(button('Review changes'))
  const changes = () => [...dialog().querySelectorAll('[aria-label=Changes] li')].map((li) => li.textContent)
  expect(changes()[0]).toContain('webroot@web.test:22Work-Keyid_rsa')
  expect(changes()[1]).toContain('oldroot@old.test:22Passwordid_rsa')
  expect(mocked.assignServerKey).not.toHaveBeenCalled()
  await type(field('Key passphrase'), 'pw')

  mocked.installServerKey.mockImplementation(async (id: string) => (id === 'old' ? Promise.reject('denied') : undefined))
  await click(button('Apply to 2 servers'))
  expect(mocked.assignServerKey.mock.calls).toEqual([['web', 'SHA256:id_rsa', 'pw']])
  expect(dialog().textContent).toContain('1 of 2 servers failed and keep their sign-in.')
  expect(dialog().querySelector('[role=alert]')!.textContent).toBe('denied')
  expect(mocked.updateServer).not.toHaveBeenCalled()
  expect(mocked.checkServer.mock.calls.map(([id]) => id)).toEqual(['web'])
})

it('names the servers and sessions of a key before it is removed', async () => {
  mocked.listAccessSessions.mockResolvedValue({ rows: [{ serverId: 'web', type: 'dedicated-shell' }], total: 1, page: 1, pageSize: 100 })
  await render()
  await click(button('Remove Key'))
  expect(mocked.listAccessSessions).toHaveBeenCalledWith(expect.objectContaining({ serverIds: ['web', 'db'], status: 'connected' }))
  expect(dialog().textContent).toContain('These 2 servers sign in with it and stay in the list, but without a sign-in.')
  expect([...dialog().querySelectorAll('li')].map((li) => li.textContent)).toEqual(['webroot@web.testDedicated Shell', 'dbroot@db.testNo open session'])
  expect(mocked.removeLocalSSHKey).not.toHaveBeenCalled()
  await click(button('Remove and unassign'))
  expect(mocked.removeLocalSSHKey).toHaveBeenCalledWith('SHA256:Work-Key', ['web', 'db'])
  expect(mocked.listServers).toHaveBeenCalled()
})

it('drops a key that another window removed', async () => {
  await render()
  expect(cards()).toHaveLength(2)
  mocked.listLocalSSHKeys.mockResolvedValue([found])
  useServersStore.setState({ servers: [{ ...web, keyPath: '' }, db, old] })
  await act(async () => listeners.get('credentials:changed')!.forEach((tell) => tell()))
  expect(cards().map((c) => c.textContent)).toEqual(['id_rsassh-rsaNot usedReadable by others'])
  expect(container.querySelector('header')!.textContent).toContain('1 credential, 3 servers')
  await click(button('Show All'))
  expect(table()).toContain('webrootSign-in not set up')
})

it('renames a credential', async () => {
  await render()
  await click(button('Rename'))
  await type(field('Name'), 'Live')
  await click(button('Rename'))
  expect(mocked.renameLocalSSHKey).toHaveBeenCalledWith('SHA256:Work-Key', 'Live')
})

it('warns of another host key and never offers to trust it', async () => {
  await render()
  const view = () => [...document.querySelectorAll<HTMLElement>('[title="View host key"]')][0]
  await click(view())
  expect(dialog().textContent).toContain('First seenN/A')
  mocked.verifyServerHostKey.mockResolvedValue({ ...hostKey, status: 'changed', offered: { type: 'ssh-ed25519', fingerprint: 'SHA256:evil' } })
  await click(button('Verify Host Key'))
  expect(dialog().querySelector('[role=alert]')!.textContent).toContain('another key than the one on record')
  expect(dialog().textContent).toContain('SHA256:evil')
  expect(button('Trust this key')).toBeUndefined()

  mocked.verifyServerHostKey.mockResolvedValue({ ...hostKey, status: 'none', keys: [], offered: { type: 'ssh-ed25519', fingerprint: 'SHA256:new' } })
  await click(button('Verify Host Key'))
  expect(mocked.trustServerHostKey).not.toHaveBeenCalled()
  await click(button('Trust this key'))
  expect(mocked.trustServerHostKey).toHaveBeenCalledWith('web', 'SHA256:new')
})

it('asks before a host key is forgotten', async () => {
  await render()
  await click(button('Forget Host Key'))
  expect(mocked.forgetServerHostKey).not.toHaveBeenCalled()
  const confirm = document.querySelector<HTMLElement>('[role=alertdialog]')!
  expect(confirm.textContent).toContain('Your own keys are not touched.')
  await click([...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Forget')!)
  expect(mocked.forgetServerHostKey).toHaveBeenCalledWith('web')
  expect(mocked.removeLocalSSHKey).not.toHaveBeenCalled()
})

it('lists the activity, and changes no server in read-only mode', async () => {
  mocked.listSSHKeyActivity.mockResolvedValue([
    { at: '2026-12-29T10:00:00Z', action: 'failed', keyId: '', name: 'Work-Key', user: 'me', server: 'web', serverId: 'web', detail: 'refused' },
    { at: '2026-12-29T09:00:00Z', action: 'created', keyId: '', name: 'New', user: 'me', server: '', serverId: '', detail: '' },
  ])
  useUIStore.setState({ globalReadOnly: true })
  await render()
  expect(button('Add to Servers').disabled).toBe(true)
  await click(button('Activity'))
  const rows = () => [...dialog().querySelectorAll('tbody tr')]
  expect(rows()).toHaveLength(2)
  expect(rows()[0].textContent).toContain('Work-KeySign-in failedmewebFailedrefused')
  await type(dialog().querySelector('input')!, 'created')
  expect(rows()).toHaveLength(1)
})
