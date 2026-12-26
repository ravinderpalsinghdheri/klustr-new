import { create } from 'zustand'
import { dbApi, type Alert, type Cluster, type Instance, type Rule, type Status } from '@/features/databases/api'

export type DatabasesView =
  | 'overview'
  | 'servers'
  | 'clusters'
  | 'analytics'
  | 'queries'
  | 'replication'
  | 'storage'
  | 'alerts'
  | 'backups'
  | 'reports'

export type DetailTab = 'overview' | 'metrics' | 'queries' | 'connections' | 'replication' | 'storage' | 'logs'

type State = {
  view: DatabasesView
  // The database whose details cover the view.
  detail: { id: string; tab: DetailTab } | null
  loaded: boolean
  problem: string
  instances: Instance[]
  status: Record<string, Status>
  clusters: Cluster[]
  alerts: Alert[]
  rules: Rule[]
  setView: (view: DatabasesView) => void
  open: (id: string, tab?: DetailTab) => void
  closeDetail: () => void
  load: () => Promise<void>
  applyStatus: (status: Status) => void
  applyAlert: (alert: Alert) => void
}

let clusterTimer: number | undefined
let request = 0

export const useDatabasesStore = create<State>()((set, get) => ({
  view: 'overview',
  detail: null,
  loaded: false,
  problem: '',
  instances: [],
  status: {},
  clusters: [],
  alerts: [],
  rules: [],
  setView: (view) => set({ view, detail: null }),
  open: (id, tab = 'overview') => set({ detail: { id, tab } }),
  closeDetail: () => set({ detail: null }),
  load: async () => {
    const mine = ++request
    try {
      const o = await dbApi.overview()
      if (mine !== request) return
      set((s) => ({
        loaded: true,
        problem: o.problem,
        instances: o.instances,
        status: Object.fromEntries(o.statuses.map((st) => [st.id, st])),
        clusters: o.clusters,
        alerts: o.alerts,
        rules: o.rules,
        detail: s.detail && o.instances.some((i) => i.id === s.detail?.id) ? s.detail : null,
      }))
    } catch (e) {
      if (mine === request) set({ loaded: true, problem: String(e) })
    }
  },
  applyStatus: (status) => {
    if (!get().instances.some((i) => i.id === status.id)) return
    set((s) => ({ status: { ...s.status, [status.id]: status } }))
    // Several databases report close together.
    clusterTimer ??= window.setTimeout(() => {
      clusterTimer = undefined
      dbApi
        .clusters()
        .then((clusters) => set({ clusters }))
        .catch(() => {})
    }, 500)
  },
  applyAlert: (alert) =>
    set((s) => ({
      alerts: s.alerts.some((a) => a.id === alert.id)
        ? s.alerts.map((a) => (a.id === alert.id ? alert : a))
        : [alert, ...s.alerts],
    })),
}))

export const isOpen = (alert: Alert) => alert.state !== 'resolved'
