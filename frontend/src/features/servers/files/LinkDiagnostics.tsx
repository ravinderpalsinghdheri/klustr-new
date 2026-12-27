import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { formatTimestamp } from '@/lib/time'
import { cn } from '@/lib/utils'
import type { FileLink } from '@/store/serverFiles'
import { HEALTH_DOT, HEALTH_TEXT } from '../health'
import { protocolName } from './linkLogin'
import { duration, EVENTS, isKnown, reason, type LinkEvent, type LinkFailure } from './linkFailure'

export function LinkDiagnostics({ link, failure, serverName }: { link: FileLink; failure: LinkFailure; serverName: string }) {
  const { label, advice } = reason(failure.category, link.protocol)
  const facts: [string, string][] = [
    ['Server', serverName],
    ['Address', link.address && link.address !== link.host ? `${link.host} (${link.address})` : link.host],
    ['Port', String(link.port)],
    ['Username', link.user],
    ['Status', label],
    ['Reason', failure.detail],
    ['Failed at', formatTimestamp(failure.at)],
    ['Last successful connection', link.lastConnected ? formatTimestamp(link.lastConnected) : 'None recorded'],
    ...(failure.attempt > 0 ? [['Attempts since then', String(failure.attempt)] as [string, string]] : []),
  ]
  return (
    <section role="alert" aria-label="Connection diagnostics" className="grid gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-xs">
      <h3 className={cn('flex items-center gap-2 text-sm font-semibold', HEALTH_TEXT.offline)}>
        <CircleAlert className="size-4" aria-hidden />
        {failure.attempt > 0 ? 'Connection failed' : 'Connection lost'}
      </h3>
      <dl className="allow-select grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className={cn('break-words', name === 'Status' && 'font-semibold', name === 'Reason' && 'font-mono text-[11px]')}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-border pt-3">
        <p className="font-semibold">Suggested action</p>
        <p className="mt-1 text-muted-foreground">{advice}</p>
      </div>
    </section>
  )
}

export function LinkHistoryDialog({ serverId, serverName, onClose }: { serverId: string; serverName: string; onClose: () => void }) {
  const [events, setEvents] = useState<LinkEvent[] | null>(null)
  useEffect(() => {
    let left = false
    api.fileLinkHistory(serverId).catch(() => []).then((all) => !left && setEvents(all))
    return () => {
      left = true
    }
  }, [serverId])
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Connection history</DialogTitle>
          <DialogDescription>File connections to {serverName}, newest first.</DialogDescription>
        </DialogHeader>
        {events?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No connections yet.</p>
        ) : (
          <ul className="allow-select max-h-96 min-w-0 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
            {events?.map((e, i) => {
              const { label, tone } = EVENTS[e.event] ?? { label: e.event, tone: 'checking' as const }
              return (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 px-3 py-2">
                  <span className="flex items-center gap-2 font-medium">
                    <span aria-hidden className={cn('size-2 shrink-0 rounded-full', tone === 'checking' ? 'bg-muted-foreground/60' : HEALTH_DOT[tone])} />
                    {label}
                    {(isKnown(e.category) || e.category === 'unknown') && e.event !== 'reconnected' && e.event !== 'connected' && (
                      <span className="font-normal text-muted-foreground">{reason(e.category, e.protocol).label}</span>
                    )}
                  </span>
                  <span className="text-muted-foreground tabular-nums">{formatTimestamp(e.at)}</span>
                  <span className="col-span-2 pl-4 break-words text-muted-foreground">
                    {protocolName(e.protocol)} as <span className="font-mono">{e.account}</span>
                    {(e.event === 'disconnected' || e.event === 'lost') && ` · lasted ${duration(e.seconds)}`}
                    {e.detail && <span className="block">{e.detail}</span>}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
