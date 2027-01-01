import { create } from 'zustand'

export const CARDS = ['usage', 'history', 'system', 'services', 'connection'] as const
export type CardId = (typeof CARDS)[number]

type Saved = { customize: boolean; orders: Record<string, CardId[]> }

const KEY = 'klustr.server.layout'

// Every card once, whatever was saved.
const complete = (order: unknown): CardId[] => {
  const known = Array.isArray(order) ? CARDS.filter((id) => order.includes(id)).sort((a, b) => order.indexOf(a) - order.indexOf(b)) : []
  return [...known, ...CARDS.filter((id) => !known.includes(id))]
}

function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved> | null
    const orders = Object.entries(saved?.orders ?? {}).map(([id, order]) => [id, complete(order)] as const)
    return { customize: saved?.customize === true, orders: Object.fromEntries(orders) }
  } catch {
    return { customize: false, orders: {} }
  }
}

type State = Saved & {
  setCustomize: (customize: boolean) => void
  // shown are the cards on screen, to the place in that list the card goes.
  moveCard: (serverId: string, shown: CardId[], id: CardId, to: number) => void
  resetOrder: (serverId: string) => void
}

export const useServerLayout = create<State>((set) => ({
  ...read(),
  setCustomize: (customize) => set({ customize }),
  moveCard: (serverId, shown, id, to) =>
    set((s) => {
      const moved = shown.filter((card) => card !== id)
      moved.splice(to, 0, id)
      // A card that is not shown, as for a server that is offline, keeps its place.
      const order = (s.orders[serverId] ?? [...CARDS]).map((card) => (shown.includes(card) ? moved.shift()! : card))
      return { orders: { ...s.orders, [serverId]: order } }
    }),
  resetOrder: (serverId) =>
    set((s) => ({ orders: Object.fromEntries(Object.entries(s.orders).filter(([id]) => id !== serverId)) })),
}))

useServerLayout.subscribe(({ customize, orders }) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ customize, orders }))
  } catch {
    // The layout then lasts until the app is closed.
  }
})
