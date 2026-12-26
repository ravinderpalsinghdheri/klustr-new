import { create } from 'zustand'
import { api, type ServersPortCheck as PortCheck } from '@/lib/api'

export type { PortCheck }

// An error is input that could not be checked at all.
export type PortResult = { check: PortCheck; error?: undefined } | { check?: undefined; error: string }

type State = {
  results: Record<string, PortResult>
  running: Record<string, boolean>
  // Joins the check already under way for the same host and port.
  run: (host: string, port: number, timeoutSeconds: number) => Promise<void>
}

// Results belong to an address, so a server that gets another one has none.
export const portKey = (host: string, port: number) => `${host.trim().toLowerCase()} ${port}`

const pending = new Map<string, Promise<void>>()

export const usePortChecks = create<State>((set) => ({
  results: {},
  running: {},
  run: (host, port, timeoutSeconds) => {
    const key = portKey(host, port)
    const before = pending.get(key)
    if (before) return before
    set((s) => ({ running: { ...s.running, [key]: true } }))
    const finish = (result: PortResult) => {
      pending.delete(key)
      set((s) => ({ results: { ...s.results, [key]: result }, running: { ...s.running, [key]: false } }))
    }
    const check = api.checkPort(host.trim(), port, timeoutSeconds).then(
      (data) => finish({ check: data }),
      (e) => finish({ error: String(e) }),
    )
    pending.set(key, check)
    return check
  },
}))
