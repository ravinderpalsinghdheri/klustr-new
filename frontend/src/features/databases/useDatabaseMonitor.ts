import { useEffect } from 'react'
import { toast } from 'sonner'
import { EventsOn } from '@/lib/runtime'
import { useDatabasesStore } from '@/store/databases'
import { useUIStore } from '@/store/ui'
import type { Alert, Status } from './api'
import { alertMessage } from './format'

// Runs for the life of the app: the collectors do too, so an alert shows
// whichever workspace is open.
export function useDatabaseMonitor() {
  useEffect(() => {
    const { load, applyStatus, applyAlert } = useDatabasesStore.getState()
    const stopStatus = EventsOn('databases:status', (status: Status) => applyStatus(status))
    const stopAlerts = EventsOn('databases:alert', (alert: Alert, quiet: boolean) => {
      applyAlert(alert)
      if (!quiet) announce(alert)
    })
    void load()
    return () => {
      stopStatus()
      stopAlerts()
    }
  }, [])
}

function announce(alert: Alert) {
  const show = () => {
    useUIStore.getState().setWorkspace('databases')
    useDatabasesStore.getState().setView('alerts')
  }
  const options = { id: `database-alert-${alert.id}`, description: alertMessage(alert), action: { label: 'Show', onClick: show } }
  if (alert.state === 'resolved') toast.success(`${alert.instance} recovered`, options)
  else if (alert.severity === 'critical') toast.error(`Critical: ${alert.instance}`, options)
  else toast.warning(`Warning: ${alert.instance}`, options)
}
