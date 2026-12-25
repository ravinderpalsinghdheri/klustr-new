import { create } from 'zustand'
import {
  api,
  type ServersRunbook as Runbook,
  type ServersServer as Server,
  type ServersStatus as ServerStatus,
  type ServersTask as ServerTask,
  type ServersUpdates as ServerUpdates,
} from '@/lib/api'

export type { Runbook, Server, ServerStatus, ServerTask, ServerUpdates }

// Live data and view state of the Servers workspace. It has a store of its own
// so nothing here is mixed with, or reset along with, the cluster stores.

export type ServersView = 'all' | 'sessions' | 'services' | 'updates' | 'runbooks' | 'keys'

export type SSHSession = {
  id: string
  serverId: string
  startedAt: string
  closed: boolean
}

export type UpdatesState = { data: ServerUpdates | null; error: string | null; checking: boolean }

export const INSTALL_TITLE = 'Install updates'
const UPDATES_MAX_AGE_MS = 30 * 60_000

type State = {
  servers: Server[]
  loaded: boolean
  loadError: string | null
  status: Record<string, ServerStatus>
  updates: Record<string, UpdatesState>
  tasks: ServerTask[]
  runbooks: Runbook[]
  view: ServersView
  // null means every group.
  group: string | null
  selectedId: string | null
  sessions: SSHSession[]
  activeSessionId: string | null
  drawerOpen: boolean

  load: () => Promise<void>
  loadRunbooks: () => Promise<void>
  check: (id: string, retry?: boolean) => Promise<void>
  checkAll: () => void
  checkUpdates: (id: string, refresh?: boolean) => Promise<void>
  // Drops what was read under a server's old address.
  forgetReadings: (id: string) => void
  applyTask: (task: ServerTask) => void
  setTasks: (tasks: ServerTask[]) => void
  setView: (view: ServersView) => void
  setGroup: (group: string | null) => void
  select: (id: string | null) => void
  openSession: (serverId: string) => void
  closeSession: (id: string) => void
  setActiveSession: (id: string) => void
  setSessionClosed: (id: string, closed: boolean) => void
  setDrawerOpen: (open: boolean) => void
}

const checks = new Map<string, Promise<void>>()
let sessionCounter = 0

const without = <T>(map: Record<string, T>, id: string) =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== id))

export const useServersStore = create<State>((set, get) => ({
  servers: [],
  loaded: false,
  loadError: null,
  status: {},
  updates: {},
  tasks: [],
  runbooks: [],
  view: 'all',
  group: null,
  selectedId: null,
  sessions: [],
  activeSessionId: null,
  drawerOpen: false,

  load: async () => {
    try {
      const servers = await api.listServers()
      const ids = new Set(servers.map((s) => s.id))
      const keep = <T>(map: Record<string, T>) =>
        Object.fromEntries(Object.entries(map).filter(([id]) => ids.has(id)))
      set((s) => ({
        servers,
        loaded: true,
        loadError: null,
        status: keep(s.status),
        updates: keep(s.updates),
        sessions: s.sessions.filter((session) => ids.has(session.serverId)),
        selectedId: s.selectedId && ids.has(s.selectedId) ? s.selectedId : null,
        group: s.group !== null && servers.some((server) => server.group === s.group) ? s.group : null,
      }))
    } catch (e) {
      set({ loaded: true, loadError: String(e) })
    }
  },

  loadRunbooks: async () => set({ runbooks: await api.listRunbooks() }),

  check: (id, retry = false) => {
    const running = checks.get(id)
    // A retry must not settle for a check that began before the user acted.
    if (running) return retry ? running.then(() => get().check(id, true)) : running
    const before = get().servers.find((s) => s.id === id)
    if (!before) return Promise.resolve()
    const current = () => get().servers.find((s) => s.id === id) === before
    const run = api
      .checkServer(id, retry)
      .then((status) => {
        if (!current()) return
        set((s) => ({ status: { ...s.status, [id]: status } }))
        if (status.state !== 'online') return
        const updates = get().updates[id]
        const age = Date.now() - new Date(updates?.data?.checkedAt ?? 0).getTime()
        if (!updates || (updates.data && age > UPDATES_MAX_AGE_MS)) void get().checkUpdates(id)
      })
      .catch(() => {})
      .finally(() => checks.delete(id))
    checks.set(id, run)
    return run
  },

  checkAll: () => {
    for (const server of get().servers) void get().check(server.id)
  },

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
    put({ checking: true })
    try {
      put({ data: await api.checkServerUpdates(id, refresh), error: null, checking: false })
    } catch (e) {
      put({ error: String(e), checking: false })
    }
  },

  forgetReadings: (id) =>
    set((s) => ({ status: without(s.status, id), updates: without(s.updates, id) })),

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

  setView: (view) => set({ view }),
  setGroup: (group) => set({ group }),
  select: (selectedId) => set({ selectedId }),

  openSession: (serverId) => {
    const id = `session-${++sessionCounter}`
    set((s) => ({
      sessions: [...s.sessions, { id, serverId, startedAt: new Date().toISOString(), closed: false }],
      activeSessionId: id,
      drawerOpen: true,
    }))
  },
  closeSession: (id) =>
    set((s) => {
      const sessions = s.sessions.filter((session) => session.id !== id)
      return {
        sessions,
        activeSessionId:
          s.activeSessionId === id ? (sessions[sessions.length - 1]?.id ?? null) : s.activeSessionId,
        drawerOpen: sessions.length > 0 && s.drawerOpen,
      }
    }),
  setActiveSession: (activeSessionId) => set({ activeSessionId, drawerOpen: true }),
  setSessionClosed: (id, closed) =>
    set((s) =>
      s.sessions.some((session) => session.id === id && session.closed !== closed)
        ? { sessions: s.sessions.map((session) => (session.id === id ? { ...session, closed } : session)) }
        : s,
    ),
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
}))

export const selectOpenSessions = (s: State) => s.sessions.filter((session) => !session.closed).length

export function serverById(servers: Server[], id: string): Server | undefined {
  return servers.find((s) => s.id === id)
}
