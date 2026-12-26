import { useState } from 'react'
import { BellOff, Check, ChevronDown, CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useDatabasesStore } from '@/store/databases'
import { attempt } from './actions'
import { dbApi, type Alert } from './api'
import { alertMessage, formatMetric, formatTime, isEvent, TONE_TEXT } from './format'

const MUTES = [
  { minutes: 60, label: 'For 1 hour' },
  { minutes: 480, label: 'For 8 hours' },
  { minutes: 1440, label: 'For 1 day' },
  { minutes: 10_080, label: 'For 1 week' },
]

export function AlertRow({ alert: a }: { alert: Alert }) {
  const [expanded, setExpanded] = useState(false)
  const open = useDatabasesStore((s) => s.open)
  const known = useDatabasesStore((s) => s.instances.some((i) => i.id === a.instanceId))
  const resolved = a.state === 'resolved'
  const Icon = resolved ? CircleCheck : a.severity === 'critical' ? CircleAlert : TriangleAlert
  const tone = resolved ? 'good' : a.severity === 'critical' ? 'bad' : 'warning'
  const label = resolved ? 'Resolved' : a.severity === 'critical' ? 'Critical' : 'Warning'
  const muted = a.mutedUntil !== '' && new Date(a.mutedUntil) > new Date()
  return (
    <li className="border-b border-border text-sm last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 hover:bg-muted/50">
        <span className={cn('inline-flex w-20 shrink-0 items-center gap-1.5 text-xs font-medium', TONE_TEXT[tone])}>
          <Icon className="size-4 shrink-0" aria-hidden /> {label}
        </span>
        <button
          type="button"
          disabled={!known}
          onClick={() => open(a.instanceId)}
          className="max-w-48 truncate rounded-sm font-medium underline-offset-4 outline-none enabled:hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {a.instance}
        </button>
        <span className="min-w-40 flex-1 truncate text-xs text-muted-foreground" title={alertMessage(a)}>
          {alertMessage(a)}
        </span>
        <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatTime(a.startedAt)}</span>
        {a.state === 'acknowledged' && <span className="rounded bg-muted px-1.5 py-px text-[10px] font-medium">Acknowledged</span>}
        {muted && !resolved && <BellOff className="size-3.5 text-muted-foreground" aria-label="Muted" />}
        {!resolved && (
          <div className="flex items-center gap-1">
            {a.state === 'active' && (
              <Button size="xs" variant="outline" onClick={() => void attempt('Could not acknowledge the alert', dbApi.acknowledge(a.id))}>
                <Check /> Acknowledge
              </Button>
            )}
            <Button size="xs" variant="outline" onClick={() => void attempt('Could not resolve the alert', dbApi.resolve(a.id))}>
              Resolve
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="xs" variant="outline">
                  Mute <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {MUTES.map((m) => (
                  <DropdownMenuItem key={m.minutes} onSelect={() => void attempt('Could not mute the alert', dbApi.mute(a.id, m.minutes))}>
                    {m.label}
                  </DropdownMenuItem>
                ))}
                {muted && <DropdownMenuItem onSelect={() => void attempt('Could not unmute the alert', dbApi.mute(a.id, 0))}>Unmute</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="Alert details" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDown className={cn('transition-transform', expanded && 'rotate-180')} />
        </Button>
      </div>
      {expanded && (
        <div className="grid gap-x-6 gap-y-1 bg-muted/20 px-3 py-2 text-xs @2xl:grid-cols-2">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
            {!isEvent(a.metric) && (
              <>
                <dt className="text-muted-foreground">Last value</dt>
                <dd className="tabular-nums">{formatMetric(a.metric, a.value)}</dd>
                <dt className="text-muted-foreground">Worst value</dt>
                <dd className="tabular-nums">{formatMetric(a.metric, a.peak)}</dd>
                <dt className="text-muted-foreground">Threshold</dt>
                <dd className="tabular-nums">{formatMetric(a.metric, a.threshold)}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Started</dt>
            <dd>{formatTime(a.startedAt)}</dd>
            {a.resolvedAt && (
              <>
                <dt className="text-muted-foreground">Resolved</dt>
                <dd>{formatTime(a.resolvedAt)}</dd>
              </>
            )}
            {muted && (
              <>
                <dt className="text-muted-foreground">Muted until</dt>
                <dd>{formatTime(a.mutedUntil)}</dd>
              </>
            )}
          </dl>
          <ol className="space-y-1">
            {a.events.map((e, i) => (
              <li key={i} className="flex gap-3">
                <span className="shrink-0 text-muted-foreground tabular-nums">{formatTime(e.at)}</span> {e.text}
              </li>
            ))}
          </ol>
        </div>
      )}
    </li>
  )
}
