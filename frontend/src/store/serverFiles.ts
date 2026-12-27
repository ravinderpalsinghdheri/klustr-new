import { create } from 'zustand'
import {
  api, type ServersFileEntry as FileEntry, type ServersFileLink as FileLink, type ServersTransfer as Transfer,
} from '@/lib/api'

export type { FileEntry, FileLink, Transfer }

// The panels of the file manager and of the FTP / SFTP window, and the running transfers. They have a store
// because they outlive the view: a copy goes on, and both folders stay open,
// while the user looks at something else.

// left and right belong to the file manager, local and remote to the window of one server.
export type Side = 'left' | 'right' | 'local' | 'remote'
const ACROSS: Record<Side, Side> = { left: 'right', right: 'left', local: 'remote', remote: 'local' }
export const SIDES = Object.keys(ACROSS) as Side[]
export const otherSide = (side: Side): Side => ACROSS[side]

export type SortKey = 'name' | 'modified' | 'size'
export type Sort = { key: SortKey; desc: boolean }

export type Pane = {
  // A server, the id of a file link, or '' for this computer.
  serverId: string | null
  // '' until the first listing says where the user's home is.
  path: string
  entries: FileEntry[]
  loaded: boolean
  loading: boolean
  error: string | null
  back: string[]
  forward: string[]
  selected: string[]
  // Where a Shift selection starts and the arrow keys go on from.
  anchor: string | null
  query: string
  sort: Sort
}

const EMPTY: Pane = {
  serverId: null, path: '', entries: [], loaded: false, loading: false, error: null, back: [], forward: [],
  selected: [], anchor: null, query: '', sort: { key: 'name', desc: false },
}

type State = {
  panes: Record<Side, Pane>
  // The left panel's share of the width.
  ratio: number
  transfers: Transfer[]
  // Connections of the FTP / SFTP window, by id.
  links: Record<string, FileLink>

  patch: (side: Side, next: Partial<Pane>) => void
  setServer: (side: Side, serverId: string) => void
  go: (side: Side, path: string) => Promise<void>
  back: (side: Side) => Promise<void>
  forward: (side: Side) => Promise<void>
  refresh: (side: Side) => Promise<void>
  setRatio: (ratio: number) => void
  setTransfers: (transfers: Transfer[]) => void
  applyTransfer: (transfer: Transfer) => void
  dropTransfer: (id: string) => void
  applyLink: (link: FileLink) => void
}

// The latest request of each panel; an answer to an earlier one is dropped.
const requests: Record<Side, number> = { left: 0, right: 0, local: 0, remote: 0 }

export const isActive = (t: Transfer) => t.state === 'running' || t.state === 'waiting'
export const isFinished = (t: Transfer) => !isActive(t) && t.state !== 'paused'

export const useServerFiles = create<State>((set, get) => {
  const patch = (side: Side, next: Partial<Pane>) =>
    set((s) => ({ panes: { ...s.panes, [side]: { ...s.panes[side], ...next } } }))

  const read = async (side: Side, path: string, arrive: (pane: Pane) => Partial<Pane>) => {
    const { serverId } = get().panes[side]
    if (serverId === null) return
    const request = ++requests[side]
    patch(side, { loading: true, error: null })
    try {
      const listing = await api.listServerFiles(serverId, path)
      if (request !== requests[side]) return
      const pane = get().panes[side]
      const names = new Set(listing.entries.map((e) => e.name))
      const same = pane.path === listing.path
      patch(side, {
        selected: same ? pane.selected.filter((name) => names.has(name)) : [],
        anchor: same ? pane.anchor : null,
        query: same ? pane.query : '',
        ...arrive(pane),
        path: listing.path,
        entries: listing.entries,
        loaded: true,
        loading: false,
      })
    } catch (e) {
      if (request !== requests[side]) return
      const pane = get().panes[side]
      // A folder that cannot be opened leaves the user where they were; one
      // that can no longer be read must not go on showing its old content.
      const gone = path === pane.path
      patch(side, { loading: false, error: `${path || 'Home folder'}: ${String(e)}`, ...(gone && { entries: [], selected: [] }) })
    }
  }

  return {
    panes: { left: EMPTY, right: EMPTY, local: { ...EMPTY, serverId: '' }, remote: EMPTY },
    ratio: 0.5,
    transfers: [],
    links: {},

    patch,
    setServer: (side, serverId) => {
      requests[side]++
      patch(side, { ...EMPTY, serverId, sort: get().panes[side].sort })
    },
    go: (side, path) =>
      read(side, path, (pane) =>
        pane.path === path ? {} : { back: [...pane.back, pane.path].slice(-50), forward: [] },
      ),
    back: async (side) => {
      const to = get().panes[side].back.at(-1)
      if (to) await read(side, to, (p) => ({ back: p.back.slice(0, -1), forward: [p.path, ...p.forward] }))
    },
    forward: async (side) => {
      const to = get().panes[side].forward[0]
      if (to) await read(side, to, (p) => ({ back: [...p.back, p.path], forward: p.forward.slice(1) }))
    },
    refresh: (side) => read(side, get().panes[side].path, () => ({})),
    setRatio: (ratio) => set({ ratio: Math.min(0.8, Math.max(0.2, ratio)) }),

    // Events may have arrived while the list was on its way; those are newer.
    setTransfers: (transfers) =>
      set((s) => ({
        transfers: [...s.transfers.filter((t) => !transfers.some((o) => o.id === t.id)),
          ...transfers.map((t) => s.transfers.find((o) => o.id === t.id) ?? t)],
      })),
    applyTransfer: (transfer) => {
      set((s) => ({
        transfers: s.transfers.some((t) => t.id === transfer.id)
          ? s.transfers.map((t) => (t.id === transfer.id ? transfer : t))
          : [transfer, ...s.transfers],
      }))
      if (isActive(transfer)) return
      const changed = transfer.kind === 'delete' ? transfer.request.fromId : transfer.request.toId
      for (const side of SIDES) {
        const pane = get().panes[side]
        if (pane.serverId === changed && pane.loaded) void get().refresh(side)
      }
    },
    dropTransfer: (id) => set((s) => ({ transfers: s.transfers.filter((t) => t.id !== id) })),
    applyLink: (link) => set((s) => ({ links: { ...s.links, [link.id]: link } })),
  }
})
