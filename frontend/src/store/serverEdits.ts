import { create } from 'zustand'
import type { ServersEdit as Edit } from '@/lib/api'

export type { Edit }

// Files of servers that are open in applications of this computer.

type State = {
  edits: Edit[]
  // The edit whose conflict is on screen.
  resolving: string | null
  apply: (edit: Edit) => void
  resolve: (id: string | null) => void
}

export const isPending = (e: Edit) => e.state !== 'synced'
export const pendingOf = (linkId: string) => useServerEdits.getState().edits.filter((e) => e.linkId === linkId && isPending(e))

export const useServerEdits = create<State>()((set) => ({
  edits: [],
  resolving: null,
  // Answers and events travel on two ways, so an older state may come last.
  apply: (edit) =>
    set((s) => {
      const known = s.edits.find((e) => e.id === edit.id)
      if (known && known.revision >= edit.revision) return s
      if (edit.state === 'closed') return { edits: s.edits.filter((e) => e.id !== edit.id), resolving: s.resolving === edit.id ? null : s.resolving }
      return {
        edits: known ? s.edits.map((e) => (e.id === edit.id ? edit : e)) : [...s.edits, edit],
        resolving: s.resolving === edit.id && edit.state === 'synced' ? null : s.resolving,
      }
    }),
  resolve: (resolving) => set({ resolving }),
}))
