import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, type ServersKeyActivity } from '@/lib/api'
import { formatTimestamp } from '@/lib/time'
import { cn } from '@/lib/utils'
import { HEALTH_TEXT } from '../health'
import { FilterInput } from '../parts'

const ACTIONS: Record<string, string> = {
  created: 'Created', imported: 'Added from a file', renamed: 'Renamed', assigned: 'Given to server', unassigned: 'Taken from server',
  used: 'Signed in', failed: 'Sign-in failed', removed: 'Removed from the list',
}

export function ActivityDialog({ onClose }: { onClose: () => void }) {
  const [events, setEvents] = useState<ServersKeyActivity[] | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  useEffect(() => {
    let left = false
    api.listSSHKeyActivity().then((all) => !left && setEvents(all)).catch((e) => !left && setError(String(e)))
    return () => {
      left = true
    }
  }, [])
  const query = filter.trim().toLowerCase()
  const shown = events?.filter((e) => [e.name, e.server, e.user, ACTIONS[e.action] ?? e.action].some((v) => v.toLowerCase().includes(query)))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Credential activity</DialogTitle>
          <DialogDescription>Newest first, the last 1000. A sign-in is noted once a day for each credential and server. Sign-ins through the SSH agent do not tell which key was used, so they are not listed.</DialogDescription>
        </DialogHeader>
        <FilterInput value={filter} onChange={setFilter} placeholder="Search activity" />
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <div className="h-96 max-h-[60vh] overflow-auto rounded-md border border-border">
          <table aria-label="Credential activity" className="allow-select w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-popover">
              <tr className="border-b border-border text-left text-muted-foreground">
                {['Time', 'Credential', 'Action', 'User', 'Server', 'Result'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown?.map((e, i) => (
                <tr key={i} className="border-b border-border align-top last:border-b-0">
                  <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground tabular-nums">{formatTimestamp(e.at)}</td>
                  <td className="px-3 py-1.5 break-all">{e.name || '–'}</td>
                  <td className="px-3 py-1.5 whitespace-nowrap">{ACTIONS[e.action] ?? e.action}</td>
                  <td className="px-3 py-1.5">{e.user || '–'}</td>
                  <td className="px-3 py-1.5">{e.server || '–'}</td>
                  <td className="px-3 py-1.5">
                    <span className={cn(e.action === 'failed' ? HEALTH_TEXT.offline : HEALTH_TEXT.online)}>{e.action === 'failed' ? 'Failed' : 'OK'}</span>
                    {e.detail && <span className="block break-words text-muted-foreground">{e.detail}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown?.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">{events?.length ? 'Nothing found.' : 'Nothing yet. It is noted from this version on.'}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
