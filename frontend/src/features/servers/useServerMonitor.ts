import { useEffect } from 'react'
import { EventsOn } from '@/lib/runtime'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'

// A server that is away is looked for at this pace whatever the interval for
// metrics is, so its return does not go unnoticed for minutes. Each failure
// doubles the wait.
export const OFFLINE_INTERVAL_MS = 15_000
// Nobody looks at the metrics while the clusters are open.
export const HIDDEN_INTERVAL_MS = 60_000
const TICK_MS = 1_000

// The one schedule for all servers, for the life of the app, whichever
// workspace is open. Metrics have nothing to watch, so they are read on a
// timer; a login, logout or lost connection arrives as an event and is checked
// at once.
export function useServerMonitor() {
  const visible = useUIStore((s) => s.workspace === 'servers')
  const auto = useUIStore((s) => s.serverAutoRefresh)
  const refreshMs = useUIStore((s) => s.serverRefreshSeconds) * 1_000
  useEffect(
    () => EventsOn('servers:connection', (id: string) => void useServersStore.getState().check(id)),
    [],
  )
  useEffect(() => {
    const { load, checkDue } = useServersStore.getState()
    // At first only the servers nothing is known about.
    void load().then(() => useUIStore.getState().serverAutoRefresh && checkDue(Infinity, Infinity))
  }, [visible])
  useEffect(() => {
    // Off means off: what was read last stays, with its time.
    if (!auto) return
    const least = visible ? 0 : HIDDEN_INTERVAL_MS
    const tick = () =>
      useServersStore.getState().checkDue(Math.max(refreshMs, least), Math.max(OFFLINE_INTERVAL_MS, least))
    tick()
    const timer = window.setInterval(tick, TICK_MS)
    // This computer's own network is back, so the servers may be too.
    const { endBackoff } = useServersStore.getState()
    window.addEventListener('online', endBackoff)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', endBackoff)
    }
  }, [visible, auto, refreshMs])
}
