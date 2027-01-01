import { create } from 'zustand'
import {
  api,
  type ServersGroup as ServerGroup,
  type ServersRunbook as Runbook,
  type ServersServer as Server,
  type ServersStatus as ServerStatus,
  type ServersTask as ServerTask,
  type ServersUpdates as ServerUpdates,
} from '@/lib/api'

export type { Runbook, Server, ServerGroup, ServerStatus, ServerTask, ServerUpdates }

// Live data and view state of the Servers workspace. It has a store of its own
// so nothing here is mixed with, or reset along with, the cluster stores.

export type ServersView = 'all' | 'groups' | 'files' | 'services' | 'updates' | 'telnet' | 'runbooks' | 'keys' | 'logs'

export type SessionState = 'connecting' | 'connected' | 'disconnected'

export type SSHSession = {
  id: string
  serverId: string
  startedAt: string
  // Tells the tabs of one server apart.
  number: number
  state: SessionState
}

// The mounts of a server's last reading, and those that have gone since.
export type DiskHistory = { mounted: string[]; gone: { mount: string; since: string }[] }

// Mounts that come and go with containers and logins, which is no news.
const PASSING_MOUNTS = ['/var/lib/kubelet/', '/var/lib/docker/', '/var/lib/containers/', '/run/']

export function trackDisks(before: DiskHistory | undefined, mounted: string[], at: string): DiskHistory {
  const lost = (before?.mounted ?? []).filter(
    (mount) => !mounted.includes(mount) && !PASSING_MOUNTS.some((prefix) => mount.startsWith(prefix)),
  )
  const known = (before?.gone ?? []).filter((g) => !mounted.includes(g.mount))
  return { mounted, gone: [...known, ...lost.map((mount) => ({ mount, since: at }))] }
}

// packageState is the state the server's packages were in for this reading.
export type UpdatesState = { data: ServerUpdates | null; error: string | null; checking: boolean; packageState?: string }

export const INSTALL_TITLE = 'Install updates'
const UPDATES_MAX_AGE_MS = 30 * 60_000

type State = {
  servers: Server[]
  groups: ServerGroup[]
  loaded: boolean
  loadError: string | null
  status: Record<string, ServerStatus>
  // Set while the user's Connect or Disconnect is under way.
  switching: Record<string, 'connect' | 'disconnect'>
  // When each server's metrics were last read, kept while it is away.
  lastRead: Record<string, string>
  // Each server's last good reading, shown as an old one while there is no other.
  lastGood: Record<string, ServerStatus>
  // How many checks in a row gave no reading.
  failures: Record<string, number>
  // When a server that is offline was first found so, '' when it has not been
  // reached since the app started.
  offlineSince: Record<string, string>
  disks: Record<string, DiskHistory>
  updates: Record<string, UpdatesState>
  // The server the Updates view opened for.
  updatesFor: string | null
  tasks: ServerTask[]
  runbooks: Runbook[]
  view: ServersView
  // The server whose FTP / SFTP window covers the list.
  filesFor: string | null
  // The server the Logs view opened for, null for all of them.
  logsFor: string | null
  selectedId: string | null
  sessions: SSHSession[]
  activeSessionId: string | null
  drawerOpen: boolean

  load: () => Promise<void>
  // Leaves the servers and their readings alone, as every change to a group does.
  loadGroups: () => Promise<void>
  loadRunbooks: () => Promise<void>
  check: (id: string, retry?: boolean) => Promise<void>
  // Reads everything of every server, as the user asked for it.
  checkAll: () => Promise<void>
  // Both do nothing while either is under way for the server.
  connect: (id: string) => Promise<ServerStatus | undefined>
  disconnect: (id: string) => Promise<boolean>
  // Checks the servers whose last check is older than the interval for their
  // state. One that keeps failing is asked less and less often.
  checkDue: (onlineMs: number, offlineMs: number) => void
  // Forgets how often the checks failed, so the next ones come soon.
  endBackoff: () => void
  checkUpdates: (id: string, refresh?: boolean) => Promise<void>
  // Drops what was read under a server's old address.
  forgetReadings: (id: string) => void
  // Drops the note about a disk that is no longer mounted.
  dismissDisk: (id: string, mount: string) => void
  applyTask: (task: ServerTask) => void
  setTasks: (tasks: ServerTask[]) => void
  setView: (view: ServersView) => void
  openFiles: (serverId: string | null) => void
  // Opens the connection history, of one server or of all.
  openLogs: (serverId: string | null) => void
  // Opens the waiting updates, with those of one server unfolded.
  openUpdates: (serverId: string | null) => void
  select: (id: string | null) => void
  openSession: (serverId: string) => void
  closeSession: (id: string) => void
  closeAllSessions: () => void
  // Puts a tab at a place in the row. Its shell does not notice.
  moveSession: (id: string, to: number) => void
  setActiveSession: (id: string) => void
  setSessionState: (id: string, state: SessionState) => void
  setDrawerOpen: (open: boolean) => void
}

const checks = new Map<string, Promise<void>>()
const checkedAt = new Map<string, number>()
// A slow server gets this long to itself before it is asked again.
const REST_MS = 5_000
// A server that keeps failing is still looked for this often.
export const MAX_BACKOFF_MS = 300_000
export const backoff = (ms: number, failures: number) =>
  failures > 1 ? Math.max(ms, Math.min(MAX_BACKOFF_MS, ms * 2 ** Math.min(failures - 1, 10))) : ms
let sessionCounter = 0

const without = <T>(map: Record<string, T>, id: string) =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== id))

export const useServersStore = create<State>((set, get) => ({
  servers: [],
  groups: [],
  loaded: false,
  loadError: null,
  status: {},
  lastRead: {},
  lastGood: {},
  failures: {},
  offlineSince: {},
  disks: {},
  switching: {},
  updates: {},
  updatesFor: null,
  tasks: [],
  runbooks: [],
  view: 'all',
  filesFor: null,
  logsFor: null,
  selectedId: null,
  sessions: [],
  activeSessionId: null,
  drawerOpen: false,

  load: async () => {
    try {
      const [servers, groups] = await Promise.all([api.listServers(), api.listServerGroups()])
      const ids = new Set(servers.map((s) => s.id))
      const keep = <T>(map: Record<string, T>) =>
        Object.fromEntries(Object.entries(map).filter(([id]) => ids.has(id)))
      set((s) => ({
        servers,
        groups,
        loaded: true,
        loadError: null,
        status: keep(s.status),
        lastRead: keep(s.lastRead),
        lastGood: keep(s.lastGood),
        failures: keep(s.failures),
        offlineSince: keep(s.offlineSince),
        disks: keep(s.disks),
        updates: keep(s.updates),
        sessions: s.sessions.filter((session) => ids.has(session.serverId)),
        selectedId: s.selectedId && ids.has(s.selectedId) ? s.selectedId : null,
      }))
    } catch (e) {
      set({ loaded: true, loadError: String(e) })
    }
  },

  loadGroups: async () => set({ groups: await api.listServerGroups() }),

  loadRunbooks: async () => set({ runbooks: await api.listRunbooks() }),

  check: (id, retry = false) => {
    const running = checks.get(id)
    // A retry must not settle for a check that began before the user acted.
    if (running) return retry ? running.then(() => get().check(id, true)) : running
    const before = get().servers.find((s) => s.id === id)
    if (!before) return Promise.resolve()
    const current = () => get().servers.find((s) => s.id === id) === before
    const started = Date.now()
    checkedAt.set(id, started)
    const run = api
      .checkServer(id, retry)
      .then((status) => {
        if (!current()) return
        const read = status.state === 'online' && !status.problem
        set((s) => ({
          status: { ...s.status, [id]: status },
          lastRead: read ? { ...s.lastRead, [id]: status.checkedAt } : s.lastRead,
          lastGood: read ? { ...s.lastGood, [id]: status } : s.lastGood,
          failures: read || status.state === 'disconnected' ? without(s.failures, id) : { ...s.failures, [id]: (s.failures[id] ?? 0) + 1 },
          disks: read
            ? { ...s.disks, [id]: trackDisks(s.disks[id], status.disks.map((d) => d.mount), status.checkedAt) }
            : s.disks,
          offlineSince:
            status.state === 'offline'
              ? { ...s.offlineSince, [id]: s.offlineSince[id] ?? (s.status[id] ? status.checkedAt : '') }
              : without(s.offlineSince, id),
        }))
        if (status.state !== 'online') return
        const updates = get().updates[id]
        const age = Date.now() - new Date(updates?.data?.checkedAt ?? 0).getTime()
        const changed = updates?.packageState !== undefined && updates.packageState !== status.packageState
        if (!updates || updates.error || changed || age > UPDATES_MAX_AGE_MS) void get().checkUpdates(id)
      })
      .catch(() => {})
      .finally(() => {
        checks.delete(id)
        checkedAt.set(id, Math.max(started, Date.now() - REST_MS))
      })
    checks.set(id, run)
    return run
  },

  checkAll: async () => {
    get().endBackoff()
    await Promise.resolve(api.expireServerReadings()).catch(() => {})
    await Promise.all(get().servers.map((server) => get().check(server.id)))
  },

  connect: async (id) => {
    if (get().switching[id]) return
    set((s) => ({ switching: { ...s.switching, [id]: 'connect' } }))
    try {
      await get().check(id, true)
      return get().status[id]
    } finally {
      set((s) => ({ switching: without(s.switching, id) }))
    }
  },

  disconnect: async (id) => {
    if (get().switching[id]) return false
    set((s) => ({ switching: { ...s.switching, [id]: 'disconnect' } }))
    try {
      await api.disconnectServer(id)
      // A check that began before the disconnect may still say online.
      await checks.get(id)
      await get().check(id)
      return true
    } finally {
      set((s) => ({ switching: without(s.switching, id) }))
    }
  },

  checkDue: (onlineMs, offlineMs) => {
    const { servers, status, failures, check } = get()
    for (const { id } of servers) {
      if (checks.has(id)) continue
      const wait = backoff(status[id]?.state === 'online' ? onlineMs : offlineMs, failures[id] ?? 0)
      if (!status[id] || Date.now() - (checkedAt.get(id) ?? 0) >= wait) void check(id)
    }
  },

  endBackoff: () => set({ failures: {} }),

  checkUpdates: async (id, refresh = false) => {
    if (get().updates[id]?.checking) return
    const put = (next: Partial<UpdatesState>) =>
      set((s) =>
        s.servers.some((server) => server.id === id)
          ? {
              updates: {
                ...s.updates,
                [id]: { ...(s.updates[id] ?? { data: null, error: null, checking: false }), ...next },
              },
            }
          : s,
      )
    const packageState = get().status[id]?.packageState
    put({ checking: true })
    try {
      put({ data: await api.checkServerUpdates(id, refresh), error: null, checking: false, packageState })
    } catch (e) {
      put({ error: String(e), checking: false })
    }
  },

  forgetReadings: (id) =>
    set((s) => ({
      status: without(s.status, id),
      lastRead: without(s.lastRead, id),
      lastGood: without(s.lastGood, id),
      failures: without(s.failures, id),
      offlineSince: without(s.offlineSince, id),
      disks: without(s.disks, id),
      updates: without(s.updates, id),
    })),

  dismissDisk: (id, mount) =>
    set((s) => {
      const history = s.disks[id]
      if (!history) return s
      return { disks: { ...s.disks, [id]: { ...history, gone: history.gone.filter((g) => g.mount !== mount) } } }
    }),

  applyTask: (task) => {
    set((s) => ({
      tasks: s.tasks.some((t) => t.id === task.id)
        ? s.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...s.tasks],
    }))
    if (task.title === INSTALL_TITLE && task.state !== 'running') void get().checkUpdates(task.serverId)
  },
  // Events may have arrived while the list was on its way; those are newer.
  setTasks: (tasks) =>
    set((s) => ({ tasks: tasks.map((t) => s.tasks.find((known) => known.id === t.id && known.state !== 'running') ?? t) })),

  // Asking for the list while the files cover it closes them.
  setView: (view) =>
    set((s) => ({
      view,
      filesFor: view === 'all' && s.view === 'all' ? null : s.filesFor,
      // The Logs entry of the sidebar shows every server.
      logsFor: view === 'logs' ? null : s.logsFor,
      updatesFor: null,
    })),
  openFiles: (filesFor) => set(filesFor ? { view: 'all', filesFor } : { filesFor }),
  openLogs: (logsFor) => set({ view: 'logs', logsFor }),
  openUpdates: (updatesFor) => set({ view: 'updates', updatesFor }),
  // Details asked for from elsewhere must not open unseen, below the files.
  select: (selectedId) => set(selectedId ? { selectedId, filesFor: null } : { selectedId }),

  openSession: (serverId) => {
    const id = `session-${++sessionCounter}`
    set((s) => {
      const taken = new Set(s.sessions.filter((session) => session.serverId === serverId).map((session) => session.number))
      let number = 1
      while (taken.has(number)) number++
      return {
        sessions: [...s.sessions, { id, serverId, number, startedAt: new Date().toISOString(), state: 'connecting' }],
        activeSessionId: id,
        drawerOpen: true,
      }
    })
  },
  closeSession: (id) =>
    set((s) => {
      const index = s.sessions.findIndex((session) => session.id === id)
      const sessions = s.sessions.filter((session) => session.id !== id)
      return {
        sessions,
        activeSessionId:
          s.activeSessionId === id ? ((sessions[index] ?? sessions[index - 1])?.id ?? null) : s.activeSessionId,
        drawerOpen: sessions.length > 0 && s.drawerOpen,
      }
    }),
  closeAllSessions: () => set({ sessions: [], activeSessionId: null, drawerOpen: false }),
  moveSession: (id, to) =>
    set((s) => {
      const moved = s.sessions.find((session) => session.id === id)
      if (!moved) return s
      const sessions = s.sessions.filter((session) => session.id !== id)
      sessions.splice(to, 0, moved)
      return { sessions }
    }),
  setActiveSession: (activeSessionId) => set({ activeSessionId, drawerOpen: true }),
  setSessionState: (id, state) =>
    set((s) =>
      s.sessions.some((session) => session.id === id && session.state !== state)
        ? { sessions: s.sessions.map((session) => (session.id === id ? { ...session, state } : session)) }
        : s,
    ),
  setDrawerOpen: (open) => set((s) => ({ drawerOpen: open && s.sessions.length > 0 })),
}))

export const selectOpenSessions = (s: State) => s.sessions.filter((session) => session.state !== 'disconnected').length

// Only those with a connection, not the ones still connecting.
export const selectConnectedSessions = (s: State) => s.sessions.filter((session) => session.state === 'connected').length

export const selectSessionsOn = (serverId: string) => (s: State) =>
  s.sessions.filter((session) => session.serverId === serverId && session.state !== 'disconnected').length

export function serverById(servers: Server[], id: string): Server | undefined {
  return servers.find((s) => s.id === id)
}
