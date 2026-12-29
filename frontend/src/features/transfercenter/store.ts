import { create } from 'zustand'
import { api } from '@/lib/api'
import { linkId, savedLogin, saveLogin, standardLogin, type FileLogin } from '@/features/servers/files/linkLogin'
import { EMPTY, useServerFiles, type Pane } from '@/store/serverFiles'
import { serverById, useServersStore, type Server } from '@/store/servers'
import { centerApi } from './api'

export type CenterSide = 'first' | 'second'
export const CENTER: [CenterSide, CenterSide] = ['first', 'second']

// What a panel shows. place is '' for this computer or the id of a file link.
type Shown = { place: string; path: string }

type State = {
  sides: Record<CenterSide, Shown>
  atOnce: number
  // Links being signed in to.
  connecting: string[]
  setPlace: (side: CenterSide, place: string) => void
  setAtOnce: (n: number) => void
  connect: (login: FileLogin, secret: string) => Promise<void>
}

export const MAX_AT_ONCE = 6
const KEY = 'klustr.transfers'
const isPlace = (v: unknown): v is string => v === '' || (typeof v === 'string' && v.startsWith('sftp:'))

// Places, folders and the width of the panels. Never anything to sign in with.
type SavedSide = { place?: unknown; path?: unknown }
// 0.95.1+timestamps.104 saved a list of tabs for each side.
type Saved = { sides?: Partial<Record<CenterSide, SavedSide & { tabs?: SavedSide[]; active?: unknown }>>; atOnce?: unknown; ratio?: unknown }
function read(): Saved {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved | null) ?? {}
  } catch {
    return {}
  }
}

function restoreSide(saved: Saved, side: CenterSide): Shown {
  const from = saved.sides?.[side]
  const shown = Array.isArray(from?.tabs) ? from.tabs[Number(from.active)] : from
  if (!isPlace(shown?.place)) return { place: '', path: '' }
  return { place: shown.place, path: typeof shown.path === 'string' ? shown.path : '' }
}

const clampAtOnce = (n: unknown) => (Number.isInteger(n) ? Math.min(MAX_AT_ONCE, Math.max(1, n as number)) : 3)

// The panels a side showed before, by side and place. A server that is left
// stays connected, and comes back with its folder.
const parked = new Map<string, Pane>()
const parkedKey = (side: CenterSide, place: string) => `${side} ${place}`
const freshPane = ({ place, path }: Shown): Pane => ({ ...EMPTY, serverId: place, path })

export const useCenterStore = create<State>()((set, get) => {
  const saved = read()
  return {
    sides: { first: restoreSide(saved, 'first'), second: restoreSide(saved, 'second') },
    atOnce: clampAtOnce(saved.atOnce),
    connecting: [],
    setPlace: (side, place) => {
      const before = get().sides[side].place
      if (before === place) return
      const next = parked.get(parkedKey(side, place)) ?? freshPane({ place, path: '' })
      parked.set(parkedKey(side, before), useServerFiles.getState().swap(side, next))
      set((s) => ({ sides: { ...s.sides, [side]: { place, path: next.path } } }))
      void load(side)
      void connectPlace(place)
    },
    setAtOnce: (n) => {
      set({ atOnce: clampAtOnce(n) })
      void centerApi.setTransfersAtOnce(clampAtOnce(n))
    },
    connect: async (login, secret) => {
      const id = linkId(login.serverId, 'sftp')
      if (get().connecting.includes(id)) return
      set((s) => ({ connecting: [...s.connecting, id] }))
      try {
        const link = await api.openFileLink(login, secret)
        useServerFiles.getState().applyLink(link)
        if (link.state !== 'connected') return
        const server = serverById(useServersStore.getState().servers, login.serverId)
        if (server && savedLogin(server).protocol === 'sftp') saveLogin(login, server)
        for (const side of CENTER) if (useServerFiles.getState().panes[side].serverId === id) void load(side)
      } finally {
        set((s) => ({ connecting: s.connecting.filter((c) => c !== id) }))
      }
    },
  }
})

// The FTP side of a server that has one belongs to the other window.
export function sftpLogin(server: Server): FileLogin {
  const login = savedLogin(server)
  return login.protocol === 'sftp' ? login : standardLogin(server, 'sftp')
}

const serverOf = (place: string) => serverById(useServersStore.getState().servers, place.slice(place.indexOf(':') + 1))

async function connectPlace(place: string) {
  const server = serverOf(place)
  const state = useServerFiles.getState().links[place]?.state
  if (!place || !server || state === 'connected' || state === 'connecting') return
  await useCenterStore.getState().connect(sftpLogin(server), '').catch(console.error)
}

// Shows a server another window asked for: where it already is, or else on the
// right. The server that was there stays connected.
export async function showWanted() {
  const id = await centerApi.takeWanted()
  if (!id) return
  await useServersStore.getState().load()
  if (!serverById(useServersStore.getState().servers, id)) return
  const place = linkId(id, 'sftp')
  const { sides, setPlace } = useCenterStore.getState()
  if (CENTER.some((side) => sides[side].place === place)) await connectPlace(place)
  else setPlace('second', place)
}

// Reads the folder a side shows, or home when that is gone.
export async function load(side: CenterSide) {
  const files = useServerFiles.getState()
  const { serverId, path, home } = files.panes[side]
  const left = () => useServerFiles.getState().panes[side].serverId !== serverId
  if (serverId === null || (serverId !== '' && files.links[serverId]?.state !== 'connected')) return
  if (path && !home) {
    try {
      const { path: at } = await api.listServerFiles(serverId, '')
      if (left()) return
      files.patch(side, { home: at })
    } catch {
      // The folder itself says what is wrong.
    }
  }
  if (left()) return
  await files.refresh(side)
  const now = useServerFiles.getState().panes[side]
  if (!now.error || now.loaded || !now.path || left()) return
  await files.go(side, '')
  if (!left() && !useServerFiles.getState().panes[side].error) files.patch(side, { error: `${now.error}. This is your home folder instead.` })
}

// Shows the saved places, without signing in anywhere, and saves every change.
export async function startCenter(): Promise<() => void> {
  const { servers } = useServersStore.getState()
  const files = useServerFiles.getState()
  const known = (place: string) => place === '' || servers.some((s) => place === linkId(s.id, 'sftp'))
  const saved = read()
  if (typeof saved.ratio === 'number') files.setRatio(saved.ratio)
  const links = await api.listFileLinks().catch(() => [])
  links.forEach(files.applyLink)
  void centerApi.setTransfersAtOnce(useCenterStore.getState().atOnce).catch(console.error)
  for (const side of CENTER) {
    const last = useCenterStore.getState().sides[side]
    const shown = known(last.place) ? last : { place: '', path: '' }
    useCenterStore.setState((s) => ({ sides: { ...s.sides, [side]: shown } }))
    files.swap(side, freshPane(shown))
    void load(side)
  }

  const save = () => {
    const { sides, atOnce } = useCenterStore.getState()
    localStorage.setItem(KEY, JSON.stringify({ sides, atOnce, ratio: useServerFiles.getState().ratio }))
  }
  const stopFiles = useServerFiles.subscribe((s, before) => {
    for (const side of CENTER) {
      const { path, serverId } = s.panes[side]
      if (path === before.panes[side].path || !path) continue
      useCenterStore.setState((c) => (c.sides[side].place === serverId ? { sides: { ...c.sides, [side]: { place: serverId, path } } } : c))
    }
    if (s.ratio !== before.ratio) save()
  })
  const stopCenter = useCenterStore.subscribe(save)
  return () => {
    stopFiles()
    stopCenter()
    parked.clear()
  }
}
