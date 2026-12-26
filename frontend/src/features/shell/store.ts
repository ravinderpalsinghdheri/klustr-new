import { create } from 'zustand'
import { EventsOn } from '@/lib/runtime'
import { shellApi, type ShellInfo, type ShellState } from './api'

// number tells the tabs of one server apart.
export type ShellTab = { info: ShellInfo; number: number }

type State = {
  tabs: ShellTab[]
  activeId: string | null
  add: (info: ShellInfo) => void
  apply: (info: ShellInfo) => void
  remove: (id: string) => void
  activate: (id: string) => void
  move: (id: string, to: number) => void
}

// The tabs of this window. Every Dedicated Shell window is a page of its own
// and has its own store, apart from the one of the Servers workspace.
export const useShellStore = create<State>((set) => ({
  tabs: [],
  activeId: null,
  add: (info) =>
    set((s) => {
      const taken = new Set(s.tabs.filter((t) => t.info.name === info.name).map((t) => t.number))
      let number = 1
      while (taken.has(number)) number++
      return { tabs: [...s.tabs, { info, number }], activeId: info.id }
    }),
  apply: (info) => set((s) => ({ tabs: s.tabs.map((t) => (t.info.id === info.id ? { ...t, info } : t)) })),
  remove: (id) =>
    set((s) => {
      const index = s.tabs.findIndex((t) => t.info.id === id)
      const tabs = s.tabs.filter((t) => t.info.id !== id)
      const next = tabs[index] ?? tabs[index - 1]
      return { tabs, activeId: s.activeId === id ? (next?.info.id ?? null) : s.activeId }
    }),
  activate: (activeId) => set({ activeId }),
  move: (id, to) =>
    set((s) => {
      const moved = s.tabs.find((t) => t.info.id === id)
      if (!moved) return s
      const tabs = s.tabs.filter((t) => t !== moved)
      tabs.splice(to, 0, moved)
      return { tabs }
    }),
}))

export function listenForStates(): () => void {
  return EventsOn('shell:state', (info: ShellInfo) => useShellStore.getState().apply(info))
}

export function closeTab(id: string) {
  useShellStore.getState().remove(id)
  void shellApi.close(id).catch(console.error)
}

const WORKING: ShellState[] = ['connecting', 'connected', 'checking', 'reconnecting'] as ShellState[]
export const isActive = (info: ShellInfo) => WORKING.includes(info.state)

export const tabLabel = ({ info, number }: ShellTab) => (number > 1 ? `${info.name} (${number})` : info.name)

const AUTO_KEY = 'klustr.shell.autoReconnect'
export const readAutoReconnect = () => localStorage.getItem(AUTO_KEY) === 'true'
export const persistAutoReconnect = (on: boolean) => localStorage.setItem(AUTO_KEY, String(on))
