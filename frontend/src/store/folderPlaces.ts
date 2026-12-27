import { create } from 'zustand'
import { persist } from 'zustand/middleware'

const RECENT = 12
type Places = { recent: string[]; favourites: string[] }
const NONE: Places = Object.freeze({ recent: [], favourites: [] })

type State = {
  byPlace: Record<string, Places>
  visited: (serverId: string, path: string) => void
  toggleFavourite: (serverId: string, path: string) => void
  clearRecent: (serverId: string) => void
  // For a server that is removed.
  forget: (id: string) => void
}

// A server has the same folders over SFTP and on the Files page. FTP may show
// it from another root.
const keyOf = (serverId: string) => (serverId === '' ? 'local' : serverId.replace(/^sftp:/, ''))
export const placesOf = (serverId: string) => (s: State) => s.byPlace[keyOf(serverId)] ?? NONE

export const useFolderPlaces = create<State>()(
  persist(
    (set) => {
      const change = (serverId: string, next: (p: Places) => Partial<Places>) =>
        set((s) => {
          const places = placesOf(serverId)(s)
          return { byPlace: { ...s.byPlace, [keyOf(serverId)]: { ...places, ...next(places) } } }
        })
      return {
        byPlace: {},
        visited: (serverId, path) => change(serverId, (p) => ({ recent: [path, ...p.recent.filter((r) => r !== path)].slice(0, RECENT) })),
        toggleFavourite: (serverId, path) =>
          change(serverId, ({ favourites }) => ({
            favourites: favourites.includes(path) ? favourites.filter((f) => f !== path) : [...favourites, path].sort((a, b) => a.localeCompare(b)),
          })),
        clearRecent: (serverId) => change(serverId, () => ({ recent: [] })),
        forget: (id) =>
          set((s) => ({ byPlace: Object.fromEntries(Object.entries(s.byPlace).filter(([key]) => key !== id && key !== `ftp:${id}`)) })),
      }
    },
    { name: 'klustr.folderPlaces' },
  ),
)
