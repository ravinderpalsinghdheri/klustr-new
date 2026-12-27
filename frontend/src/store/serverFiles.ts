import { create } from 'zustand'
import {
  api, type ServersFileEntry as FileEntry, type ServersFileLink as FileLink, type ServersTransfer as Transfer,
} from '@/lib/api'
import { forgetFolders, rememberFolders } from './folderCache'
import { useFolderPlaces } from './folderPlaces'

export type { FileEntry, FileLink, Transfer }

// The panels of the file manager and of the FTP / SFTP window, and the running transfers. They have a store
// because they outlive the view: a copy goes on, and both folders stay open,
// while the user looks at something else.

// left and right belong to the file manager, local and remote to the window of
// one server, first and second to the Dedicated FTP/SFTP window.
export type Side = 'left' | 'right' | 'local' | 'remote' | 'first' | 'second'
const ACROSS: Record<Side, Side> = { left: 'right', right: 'left', local: 'remote', remote: 'local', first: 'second', second: 'first' }
export const SIDES = Object.keys(ACROSS) as Side[]
export const otherSide = (side: Side): Side => ACROSS[side]

// Hidden files are shown or not only in the two FTP / SFTP windows, and that is
// remembered for a server whatever the protocol, and for this computer ('').
export const canHide = (side: Side) => side !== 'left' && side !== 'right'
const placeKey = (serverId: string | null) => (serverId ?? '').replace(/^s?ftp:/, '')
const HIDDEN_KEY = 'klustr.files.showHidden'
function readShowHidden(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : []
  } catch {
    return []
  }
}

export type SortKey = 'name' | 'owner' | 'modified' | 'size' | 'type' | 'permissions'
export type Sort = { key: SortKey; desc: boolean }

export type Pane = {
  // A server, the id of a file link, or '' for this computer.
  serverId: string | null
  // '' until the first listing says where the user's home is.
  path: string
  // What that first listing said.
  home: string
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

export const EMPTY: Pane = {
  serverId: null, path: '', home: '', entries: [], loaded: false, loading: false, error: null, back: [], forward: [],
  selected: [], anchor: null, query: '', sort: { key: 'name', desc: false },
}

type State = {
  panes: Record<Side, Pane>
  // The left panel's share of the width.
  ratio: number
  transfers: Transfer[]
  // Connections of the FTP / SFTP window, by id.
  links: Record<string, FileLink>
  // The places whose hidden files are shown.
  showHidden: string[]

  patch: (side: Side, next: Partial<Pane>) => void
  toggleHidden: (side: Side) => void
  setServer: (side: Side, serverId: string) => void
  // Puts another panel in place of one and returns the one before.
  swap: (side: Side, next: Pane) => Pane
  // Shows a file link in the FTP / SFTP window, in the folder it was left in.
  showLink: (id: string) => void
  // Forgets the folders of the FTP / SFTP window and what was left of a link.
  endSession: (id: string) => void
  go: (side: Side, path: string) => Promise<void>
  // Like go for a path that was typed: a failure changes nothing and is
  // returned. Undefined when something else came first.
  visit: (side: Side, path: string) => Promise<string | null | undefined>
  // Drops the answer that is still awaited.
  stay: (side: Side) => void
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
const requests: Record<Side, number> = { left: 0, right: 0, local: 0, remote: 0, first: 0, second: 0 }

// The remote panel of each link that is not on screen.
const parked = new Map<string, Pane>()

export const isActive = (t: Transfer) => t.state === 'running' || t.state === 'waiting'
export const isFinished = (t: Transfer) => !isActive(t) && t.state !== 'paused'

export const showsHidden = (s: State, side: Side) => !canHide(side) || s.showHidden.includes(placeKey(s.panes[side].serverId))

// What is not on screen is never selected, so that no command reaches it.
function unselectHidden(s: State, side: Side): Pane {
  const pane = s.panes[side]
  if (showsHidden(s, side) || (pane.selected.length === 0 && pane.anchor === null)) return pane
  const hidden = new Set(pane.entries.filter((e) => e.hidden).map((e) => e.name))
  if (!pane.selected.some((name) => hidden.has(name)) && !hidden.has(pane.anchor ?? '')) return pane
  return {
    ...pane,
    selected: pane.selected.filter((name) => !hidden.has(name)),
    anchor: hidden.has(pane.anchor ?? '') ? null : pane.anchor,
  }
}

export const useServerFiles = create<State>((set, get) => {
  const patch = (side: Side, next: Partial<Pane>) =>
    set((s) => {
      const panes = { ...s.panes, [side]: { ...s.panes[side], ...next } }
      return { panes: { ...panes, [side]: unselectHidden({ ...s, panes }, side) } }
    })

  const leave = (path: string) => (pane: Pane): Partial<Pane> =>
    pane.path === path ? {} : { back: [...pane.back, pane.path].slice(-50), forward: [] }

  const read = async (side: Side, path: string, arrive: (pane: Pane) => Partial<Pane>, typed = false): Promise<string | null | undefined> => {
    const { serverId } = get().panes[side]
    if (serverId === null) return
    const request = ++requests[side]
    patch(side, typed ? { loading: true } : { loading: true, error: null })
    try {
      const listing = await api.listServerFiles(serverId, path)
      if (request !== requests[side]) return
      const pane = get().panes[side]
      const names = new Set(listing.entries.map((e) => e.name))
      const same = pane.path === listing.path
      rememberFolders(serverId, listing.path, listing.entries)
      // Only the Files page lists recent folders, and it has neither of these.
      const listed = serverId !== '' && !serverId.startsWith('ftp:') && side !== 'first' && side !== 'second'
      if (!same && path !== '' && listed) useFolderPlaces.getState().visited(serverId, listing.path)
      patch(side, {
        selected: same ? pane.selected.filter((name) => names.has(name)) : [],
        anchor: same ? pane.anchor : null,
        query: same ? pane.query : '',
        ...arrive(pane),
        path: listing.path,
        home: path === '' ? listing.path : pane.home,
        entries: listing.entries,
        loaded: true,
        loading: false,
        error: null,
      })
      return null
    } catch (e) {
      if (request !== requests[side]) return
      if (typed) {
        patch(side, { loading: false })
        return String(e)
      }
      const pane = get().panes[side]
      // A folder that cannot be opened leaves the user where they were; one
      // that can no longer be read must not go on showing its old content.
      const gone = path === pane.path
      patch(side, { loading: false, error: `${path || 'Home folder'}: ${String(e)}`, ...(gone && { entries: [], selected: [] }) })
    }
  }

  return {
    panes: { left: EMPTY, right: EMPTY, local: { ...EMPTY, serverId: '' }, remote: EMPTY, first: { ...EMPTY, serverId: '' }, second: EMPTY },
    ratio: 0.5,
    transfers: [],
    links: {},
    showHidden: readShowHidden(),

    patch,
    toggleHidden: (side) => {
      const key = placeKey(get().panes[side].serverId)
      const on = get().showHidden.includes(key)
      // The other window saves here too.
      const others = readShowHidden().filter((k) => k !== key)
      set((s) => {
        const showHidden = on ? others : [...others, key]
        return { showHidden, panes: { ...s.panes, [side]: unselectHidden({ ...s, showHidden }, side) } }
      })
      try {
        localStorage.setItem(HIDDEN_KEY, JSON.stringify(get().showHidden))
      } catch {
        // The choice then lasts until the app is closed.
      }
    },
    setServer: (side, serverId) => {
      requests[side]++
      patch(side, { ...EMPTY, serverId, sort: get().panes[side].sort })
    },
    swap: (side, next) => {
      const before = get().panes[side]
      requests[side]++
      patch(side, { ...next, loading: false })
      return before
    },
    showLink: (id) => {
      const { remote } = get().panes
      if (remote.serverId === id) return
      if (remote.serverId) parked.set(remote.serverId, remote)
      requests.remote++
      patch('remote', { ...(parked.get(id) ?? { ...EMPTY, serverId: id, sort: remote.sort }), loading: false })
    },
    endSession: (id) => {
      parked.delete(id)
      get().setServer('local', '')
      requests.remote++
      set((s) => ({ panes: { ...s.panes, remote: { ...EMPTY, sort: s.panes.remote.sort } } }))
    },
    go: async (side, path) => {
      await read(side, path, leave(path))
    },
    visit: (side, path) => read(side, path, leave(path), true),
    stay: (side) => {
      requests[side]++
      patch(side, { loading: false })
    },
    back: async (side) => {
      const to = get().panes[side].back.at(-1)
      if (to) await read(side, to, (p) => ({ back: p.back.slice(0, -1), forward: [p.path, ...p.forward] }))
    },
    forward: async (side) => {
      const to = get().panes[side].forward[0]
      if (to) await read(side, to, (p) => ({ back: [...p.back, p.path], forward: p.forward.slice(1) }))
    },
    refresh: async (side) => {
      await read(side, get().panes[side].path, () => ({}))
    },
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
      forgetFolders(changed)
      for (const side of SIDES) {
        const pane = get().panes[side]
        if (pane.serverId === changed && pane.loaded) void get().refresh(side)
      }
    },
    dropTransfer: (id) => set((s) => ({ transfers: s.transfers.filter((t) => t.id !== id) })),
    // The same news comes as an event and as an answer, in any order.
    applyLink: (link) =>
      set((s) => ((s.links[link.id]?.revision ?? -1) > link.revision ? s : { links: { ...s.links, [link.id]: link } })),
  }
})
