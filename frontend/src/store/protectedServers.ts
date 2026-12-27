import { useSyncExternalStore } from 'react'

// Servers on which nothing is replaced or deleted before their name is typed.
// Every window reads the saved list, so a mark counts in all of them.

const KEY = 'klustr.protectedServers'
const listeners = new Set<() => void>()

const serverOf = (place: string) => place.slice(place.indexOf(':') + 1)

function read(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

// place is a server or a file link to one; this computer ('') is never marked.
export const isProtected = (place: string) => place !== '' && read().includes(serverOf(place))

export function setProtected(place: string, on: boolean) {
  const id = serverOf(place)
  const others = read().filter((o) => o !== id)
  localStorage.setItem(KEY, JSON.stringify(on ? [...others, id] : others))
  listeners.forEach((tell) => tell())
}

export function protectedName(servers: { id: string; name: string }[], place: string): string | null {
  return isProtected(place) ? (servers.find((s) => s.id === serverOf(place))?.name ?? null) : null
}

function subscribe(tell: () => void) {
  listeners.add(tell)
  window.addEventListener('storage', tell)
  return () => {
    listeners.delete(tell)
    window.removeEventListener('storage', tell)
  }
}

export const useIsProtected = (place: string) => useSyncExternalStore(subscribe, () => isProtected(place))
