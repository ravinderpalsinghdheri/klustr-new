import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import type { AuditComment, AuditDetail, AuditFilter, AuditRow } from '@/lib/api.generated'
import { model } from '@/test/model'
import { useServersStore, type Server } from '@/store/servers'
import { ServersSidebar } from '../ServersSidebar'
import { setTimeZone, TIME_ZONE_KEY } from './format'
import { LogsView } from './LogsView'
import { NO_TERMINAL_RECORDING } from './SessionDetail'

vi.mock('@/lib/api', () => {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  return {
    api: new Proxy(calls, {
      get: (target, name: string) => (target[name] ??= vi.fn().mockResolvedValue([])),
    }),
  }
})
const listeners = new Map<string, () => void>()
vi.mock('@/lib/runtime', () => ({
  EventsOn: (name: string, cb: () => void) => {
    listeners.set(name, cb)
    return () => listeners.delete(name)
  },
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
Element.prototype.scrollIntoView = vi.fn()
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>
const initial = useServersStore.getState()

const row = (id: string, over: Partial<AuditRow> = {}) =>
  model<AuditRow>({
    id, serverId: 'web', serverName: 'web-1', environment: 'production', host: '10.0.0.3', port: 22, remoteUser: 'deploy',
    user: 'ravi', sourceIp: '192.168.1.10', type: 'terminal', initiatedBy: 'user', startedAt: '2026-12-29T09:15:02.000Z',
    connectedAt: '2026-12-29T09:15:04.000Z', endedAt: '2026-12-29T09:30:15.000Z', status: 'disconnected',
    endReason: 'The shell exited', seconds: 911, reconnects: 0, bookmarked: false, comments: 0, references: [], ...over,
  })
const detail = (r: AuditRow, over: Partial<AuditDetail> = {}): AuditDetail =>
  model<AuditDetail>({
    session: r,
    comments: [],
    references: [],
    events: [
      { id: 1, at: '2026-12-29T09:15:02.000Z', type: 'initiated', actor: 'ravi', source: 'nemesis', detail: 'Connection started by the user' },
      { id: 2, at: '2026-12-29T09:15:04.000Z', type: 'connected', actor: '', source: 'nemesis', detail: 'Signed in from 192.168.1.10' },
      { id: 3, at: '2026-12-29T09:30:15.000Z', type: 'disconnected', actor: '', source: 'nemesis', detail: 'The shell exited' },
    ],
    ...over,
  })
const server = (id: string) =>
  model<Server>({ id, name: `${id}-1`, host: '10.0.0.3', port: 22, user: 'deploy', auth: 'key', keyPath: '', role: '', tags: [] })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  useServersStore.setState(initial, true)
  for (const fn of Object.values(mocked)) fn.mockReset().mockResolvedValue([])
  mocked.accessHistoryInfo.mockResolvedValue({ available: true, error: '', user: 'ravi', path: '', health: { dropped: 0, failed: 0, lastError: '' } })
  mocked.accessHistoryFacets.mockResolvedValue({ users: ['ravi'], remoteUsers: ['deploy'], sourceIps: ['192.168.1.10'] })
  mocked.listAccessSessions.mockResolvedValue({ rows: [row('a'), row('b', { status: 'failed', connectedAt: '', seconds: 0, environment: 'staging', serverName: 'db-1' })], total: 2, page: 1, pageSize: 50 })
  mocked.getAccessSession.mockImplementation(async (id: string) => detail(row(id)))
  mocked.serverAccessSummary.mockResolvedValue({ total: 7, successful: 6, failed: 1, bookmarked: 2, lastUser: 'ravi', lastRemoteUser: 'deploy', lastConnected: '2026-12-29T09:15:04.000Z', withComments: 3, references: ['DEP-1024', 'INC-204'] })
  mocked.setAccessSessionBookmark.mockResolvedValue(undefined)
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
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>{node}</TooltipProvider>
      </QueryClientProvider>,
    ),
  )
const click = (el: Element) => act(async () => void (el as HTMLElement).click())
const button = (name: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name)!
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const dialog = () => document.querySelector<HTMLElement>('[role=dialog], [role=alertdialog]')
const inDialog = (name: string) =>
  [...dialog()!.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name)!
const comment = (over: Partial<AuditComment> = {}) =>
  model<AuditComment>({
    id: 1, sessionId: 'a', category: 'deployment', text: 'Release 2.4 deployed', author: 'ravi', createdAt: '2026-12-29T09:20:00.000Z',
    editedAt: '', deletedAt: '', deletedBy: '', mine: true,
    revisions: [{ at: '2026-12-29T09:20:00.000Z', actor: 'ravi', action: 'created', category: 'deployment', text: 'Release 2.4 deployed' }],
    ...over,
  })
const lastFilter = () => mocked.listAccessSessions.mock.calls.at(-1)![0] as AuditFilter

it('lists the recorded sessions in a compact table', async () => {
  await render(<LogsView />)
  const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent)
  expect(headers).toEqual(['Date', 'Time', 'User', 'Remote User', 'Host', 'Remote Address', 'Source IP', 'Duration', 'Status', 'Type', 'Reference', 'Saved', 'Comments'])
  const rows = container.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(2)
  expect(rows[0].textContent).toContain('ravi')
  expect(rows[0].textContent).toContain('deploy')
  expect(rows[0].textContent).toContain('Production')
  expect(rows[0].textContent).toContain('15m 11s')
  expect(rows[0].textContent).toContain('Disconnected')
  // A failed sign-in has no duration.
  expect(rows[1].textContent).toContain('—')
  expect(rows[1].textContent).toContain('Failed')
  expect(container.textContent).toContain('2 sessions')
  expect(lastFilter()).toMatchObject({ page: 1, pageSize: 50, oldest: false, environment: '', bookmarked: false })
})

it('opens a session with its connection details, timeline and terminal note', async () => {
  await render(<LogsView />)
  await click(container.querySelectorAll('tbody tr')[0])
  expect(mocked.getAccessSession).toHaveBeenCalledWith('a')
  const panel = container.querySelector('aside#session-detail-panel')!
  expect([...panel.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Connection Information', 'References', 'Comments', 'Session Timeline', 'Terminal Activity'])
  expect(panel.textContent).toContain('Remote SSH Userdeploy')
  expect(panel.textContent).toContain('Local Source IP192.168.1.10')
  const timeline = [...panel.querySelectorAll('ol[aria-label="Session timeline"] li')].map((li) => li.querySelector('.font-medium')!.textContent)
  expect(timeline).toEqual(['Connection initiated', 'Connected', 'Disconnected'])
  expect(panel.textContent).toContain(NO_TERMINAL_RECORDING)
  await click(button('Close session details'))
  expect(container.querySelector('aside#session-detail-panel')).toBeNull()
})

it('bookmarks a session without opening it', async () => {
  await render(<LogsView />)
  await click(button('Bookmark the session on web-1'))
  expect(mocked.setAccessSessionBookmark).toHaveBeenCalledWith('a', true)
  expect(mocked.getAccessSession).not.toHaveBeenCalled()
})

it('filters production activity and saved sessions, and clears the filters', async () => {
  await render(<LogsView />)
  await click(button('Production activity'))
  expect(lastFilter().environment).toBe('production')
  await click(button('Saved sessions'))
  expect(lastFilter()).toMatchObject({ environment: 'production', bookmarked: true, page: 1 })
  await click(button('Clear filters'))
  expect(lastFilter()).toMatchObject({ environment: '', bookmarked: false })
})

it('searches once the typing settles', async () => {
  vi.useFakeTimers()
  try {
    await render(<LogsView />)
    const input = container.querySelector<HTMLInputElement>('input[aria-label^="Search"]')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'web')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(lastFilter().search).toBe('')
    await act(async () => void vi.advanceTimersByTime(300))
    expect(lastFilter().search).toBe('web')
  } finally {
    vi.useRealTimers()
  }
})

it('pages through a long history', async () => {
  mocked.listAccessSessions.mockResolvedValue({ rows: [row('a')], total: 120, page: 1, pageSize: 50 })
  await render(<LogsView />)
  expect(container.textContent).toContain('Page 1 of 3')
  expect(button('Previous page').disabled).toBe(true)
  await click(button('Next page'))
  expect(lastFilter().page).toBe(2)
})

it('reloads when the history changes', async () => {
  vi.useFakeTimers()
  try {
    await render(<LogsView />)
    const before = mocked.listAccessSessions.mock.calls.length
    await act(async () => listeners.get('audit:changed')!())
    await act(async () => void vi.advanceTimersByTime(500))
    expect(mocked.listAccessSessions.mock.calls.length).toBe(before + 1)
  } finally {
    vi.useRealTimers()
  }
})

it('shows a server’s activity when opened from its details', async () => {
  useServersStore.setState({ servers: [server('web')] })
  act(() => useServersStore.getState().openLogs('web'))
  await render(<LogsView />)
  expect(lastFilter().serverId).toBe('web')
  expect(mocked.serverAccessSummary).toHaveBeenCalledWith('web')
  const summary = container.querySelector('dl[aria-label="Server activity"]')!.textContent
  expect(summary).toContain('Total sessions7')
  expect(summary).toContain('Failed1')
  expect(summary).toContain('Last userravi as deploy')
  expect(summary).toContain('With comments3')
  expect(summary).toContain('Latest referencesDEP-1024, INC-204')
  expect(container.textContent).toContain('2 sessions on web-1')
  // The sidebar entry shows every server again.
  act(() => useServersStore.getState().setView('logs'))
  await act(async () => {})
  expect(lastFilter().serverId).toBe('')
})

it('says when the history could not be opened or lost entries', async () => {
  mocked.accessHistoryInfo.mockResolvedValue({ available: false, error: 'disk full', user: '', path: '', health: { dropped: 3, failed: 0, lastError: '' } })
  await render(<LogsView />)
  expect(container.querySelector('[role=alert]')!.textContent).toContain('disk full')
  expect(container.querySelector('[role=status]')!.textContent).toContain('3 entries could not be recorded')
})

it('has a Logs entry in the Server Manager sidebar', async () => {
  await render(<ServersSidebar />)
  const entry = button('Logs')
  expect(entry).toBeDefined()
  await click(entry)
  expect(useServersStore.getState().view).toBe('logs')
})

it('shows a session’s references and comment count in the table', async () => {
  mocked.listAccessSessions.mockResolvedValue({ rows: [row('a', { references: ['DEP-1024', 'INC-204'], comments: 2 })], total: 1, page: 1, pageSize: 50 })
  await render(<LogsView />)
  const cells = container.querySelectorAll('tbody tr td')
  expect(cells[10].textContent).toBe('DEP-1024, INC-204')
  expect(cells[12].querySelector('[aria-label="2 comments"]')).not.toBeNull()
})

it('adds a comment with a deployment reference', async () => {
  mocked.addAccessComment.mockResolvedValue(comment())
  mocked.addAccessReference.mockResolvedValue({})
  await render(<LogsView />)
  await click(container.querySelectorAll('tbody tr')[0])
  expect(container.textContent).toContain('No comments yet')
  await click(button('Add comment'))
  const save = () => inDialog('Save')
  expect(save().disabled).toBe(true)
  await type(dialog()!.querySelector('textarea')!, 'Production deployment completed.')
  const [refId] = [...dialog()!.querySelectorAll('input')].filter((i) => i.placeholder === 'DEP-1024')
  await type(refId, 'DEP 1024')
  expect(dialog()!.textContent).toContain('such as DEP-1024')
  expect(save().disabled).toBe(true)
  await type(refId, 'DEP-1024')
  expect(save().disabled).toBe(false)
  await click(save())
  expect(mocked.addAccessComment).toHaveBeenCalledWith('a', '', 'Production deployment completed.')
  expect(mocked.addAccessReference).toHaveBeenCalledWith('a', 'deployment', 'DEP-1024', '')
  expect(dialog()).toBeNull()
})

it('shows comments with their edit history, and only lets their author change them', async () => {
  const edited = comment({
    editedAt: '2026-12-29T09:25:00.000Z',
    text: 'Release 2.4.1 deployed',
    revisions: [
      ...comment().revisions,
      { at: '2026-12-29T09:25:00.000Z', actor: 'ravi', action: 'edited', category: 'deployment', text: 'Release 2.4.1 deployed' },
    ],
  })
  const theirs = comment({ id: 2, author: 'asha', mine: false, text: 'Checked the logs', category: '' })
  const gone = comment({ id: 3, text: '', category: '', deletedAt: '2026-12-29T09:26:00.000Z', deletedBy: 'ravi', mine: false })
  mocked.getAccessSession.mockImplementation(async (id: string) =>
    detail(row(id), {
      comments: [edited, theirs, gone],
      references: [
        { id: 9, sessionId: id, type: 'incident', refId: 'INC-204', description: 'API errors', addedBy: 'ravi', createdAt: '2026-12-29T09:21:00.000Z', removedAt: '', removedBy: '' },
      ],
    }),
  )
  mocked.deleteAccessComment.mockResolvedValue(undefined)
  mocked.removeAccessReference.mockResolvedValue(undefined)
  await render(<LogsView />)
  await click(container.querySelectorAll('tbody tr')[0])
  const items = container.querySelectorAll('ul[aria-label="Comments"] > li')
  expect(items).toHaveLength(3)
  expect(items[0].textContent).toContain('(edited)')
  expect(items[0].textContent).toContain('Deployment')
  expect(items[0].querySelector('[aria-label="Edit comment"]')).not.toBeNull()
  expect(items[1].querySelector('[aria-label="Edit comment"]')).toBeNull()
  expect(items[2].textContent).toContain('Deleted by ravi')
  await click([...items[0].querySelectorAll('button')].find((b) => b.textContent?.startsWith('Edit history'))!)
  const history = [...items[0].querySelectorAll('ol[aria-label="Edit history"] li')].map((li) => li.textContent)
  expect(history[0]).toContain('Release 2.4 deployed')
  expect(history[1]).toContain('Edited by ravi')
  expect(container.querySelector('ul[aria-label="References"]')!.textContent).toContain('IncidentINC-204 · API errors')

  await click(items[0].querySelector('[aria-label="Delete comment"]')!)
  expect(dialog()!.textContent).toContain('stays in the session’s history')
  await click(inDialog('Delete'))
  expect(mocked.deleteAccessComment).toHaveBeenCalledWith(1)
  await click(button('Remove reference INC-204'))
  expect(mocked.removeAccessReference).toHaveBeenCalledWith(9)
})

it('edits a comment', async () => {
  mocked.getAccessSession.mockImplementation(async (id: string) => detail(row(id), { comments: [comment()] }))
  mocked.editAccessComment.mockResolvedValue(undefined)
  await render(<LogsView />)
  await click(container.querySelectorAll('tbody tr')[0])
  await click(button('Edit comment'))
  const text = dialog()!.querySelector('textarea')!
  expect(text.value).toBe('Release 2.4 deployed')
  await type(text, 'Release 2.4.1 deployed')
  await click(inDialog('Save'))
  expect(mocked.editAccessComment).toHaveBeenCalledWith(1, 'deployment', 'Release 2.4.1 deployed')
})

it('filters by comments and references', async () => {
  vi.useFakeTimers()
  try {
    await render(<LogsView />)
    await click(button('With comments'))
    expect(lastFilter()).toMatchObject({ hasComments: true, page: 1 })
    await type(container.querySelector<HTMLInputElement>('input[placeholder="Reference ID"]')!, 'INC-2')
    await act(async () => void vi.advanceTimersByTime(300))
    expect(lastFilter()).toMatchObject({ hasComments: true, refId: 'INC-2' })
    await click(button('Clear filters'))
    expect(lastFilter()).toMatchObject({ hasComments: false, refId: '', refType: '' })
  } finally {
    vi.useRealTimers()
  }
})

it('exports what the filters match, in every page', async () => {
  mocked.exportAccessHistory.mockResolvedValue('/home/ravi/history.csv')
  await render(<LogsView />)
  await click(button('Production activity'))
  await act(async () => void button('Export').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const items = [...document.querySelectorAll('[role=menuitem]')]
  expect(items.map((i) => i.textContent)).toEqual(['Export 2 as CSV', 'Export 2 as JSON'])
  await click(items[0])
  expect(mocked.exportAccessHistory).toHaveBeenCalledWith(expect.objectContaining({ environment: 'production', page: 0, pageSize: 0 }), 'csv')
})

it('previews a deletion by the retention policy before it deletes', async () => {
  mocked.accessRetention.mockResolvedValue({ days: 0, keepBookmarked: true })
  mocked.accessAdminTrail.mockResolvedValue([{ id: 1, at: '2026-12-29T09:00:00.000Z', actor: 'ravi', action: 'export', detail: 'Exported 2 sessions as CSV' }])
  mocked.previewAccessRetention.mockResolvedValue({ cutoff: '2026-09-30T09:00:00.000Z', sessions: 12, comments: 3, references: 1, keptBookmarked: 2, oldest: '2026-01-02T09:00:00.000Z' })
  mocked.applyAccessRetention.mockResolvedValue(12)
  mocked.setAccessRetention.mockResolvedValue(undefined)
  await render(<LogsView />)
  await click(button('History settings'))
  expect(dialog()!.textContent).toContain('Exported 2 sessions as CSV')
  expect(inDialog('Preview deletion').disabled).toBe(true)
  // Choosing a period is the select's job; set it through its options.
  const trigger = dialog()!.querySelector<HTMLElement>('[aria-label^="Keep sessions for:"]')!
  await act(async () => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await click([...document.querySelectorAll('[role=menuitemradio]')].find((o) => o.textContent === '90 days')!)
  await click(inDialog('Save policy'))
  expect(mocked.setAccessRetention).toHaveBeenCalledWith({ days: 90, keepBookmarked: true })
  await click(inDialog('Preview deletion'))
  const preview = document.querySelector('[aria-label="Deletion preview"]')!.textContent
  expect(preview).toContain('12 sessions started before')
  expect(preview).toContain('3 comments and 1 reference')
  expect(preview).toContain('2 bookmarked sessions are kept')
  expect(mocked.applyAccessRetention).not.toHaveBeenCalled()
  await click(inDialog('Delete 12'))
  const confirm = document.querySelector('[role=alertdialog]')!
  expect(confirm.textContent).toContain('deleted for good')
  await click([...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!)
  expect(mocked.applyAccessRetention).toHaveBeenCalledWith({ days: 90, keepBookmarked: true }, 12)
})

it('keeps sessions for a custom number of days', async () => {
  mocked.accessRetention.mockResolvedValue({ days: 45, keepBookmarked: false })
  mocked.accessAdminTrail.mockResolvedValue([])
  mocked.setAccessRetention.mockResolvedValue(undefined)
  await render(<LogsView />)
  await click(button('History settings'))
  expect(dialog()!.querySelector('[aria-label^="Keep sessions for:"]')!.textContent).toBe('Custom…')
  const days = dialog()!.querySelector<HTMLInputElement>('input[type=number]')!
  expect(days.value).toBe('45')
  await type(days, '5000')
  expect(inDialog('Save policy').disabled).toBe(true)
  await type(days, '14')
  await click(inDialog('Save policy'))
  expect(mocked.setAccessRetention).toHaveBeenCalledWith({ days: 14, keepBookmarked: false })
})

it('shows times in the chosen time zone and remembers it', async () => {
  try {
    await render(<LogsView />)
    const zone = container.querySelector<HTMLElement>('[aria-label^="Time zone:"]')!
    expect(zone.textContent).toContain('This computer')
    await act(async () => void zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await click([...document.querySelectorAll('[role=menuitemradio]')].find((o) => o.textContent === 'Asia/Tokyo')!)
    expect(localStorage.getItem(TIME_ZONE_KEY)).toBe('Asia/Tokyo')
    // 09:15:02 UTC is 18:15:02 in Tokyo.
    expect(container.querySelector('tbody tr td:nth-child(2)')!.textContent).toMatch(/06:15:02\sPM/)
  } finally {
    setTimeZone('')
  }
})
