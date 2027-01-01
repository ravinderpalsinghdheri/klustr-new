import { useState } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { UsageBar } from '@/features/_shared/UsageBar'
import { useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { CompareDialog } from './CompareDialog'
import { connect } from './connect'
import { CPU_WARN, DISK_WARN, formatBytes, HEALTH_TEXT, MEMORY_WARN } from './health'
import { busiest, formatCores, resourceTotals, serverAlerts, type Alert, type Busiest, type Total } from './overview'
import type { Row } from './serverCells'

const plural = (n: number) => `${n} server${n === 1 ? '' : 's'}`

// The resources of the listed servers together, and what needs attention.
export function ServerOverview({ rows }: { rows: Row[] }) {
  const totals = resourceTotals(rows.map((r) => r.status))
  const notes = [
    totals.excluded > 0 && `${plural(totals.excluded)} without a live reading, left out.`,
    totals.repeated > 0 && `${plural(totals.repeated)} on a machine that is counted already.`,
  ].filter(Boolean)
  return (
    <div className="shrink-0 space-y-5">
      <div>
        <div className="grid grid-cols-3 gap-5 @max-xl:gap-3">
          <ResourceCard label="CPU" total={totals.cpu} top={busiest(rows, 'cpu')} warnAt={CPU_WARN} format={formatCores} unit={totals.cpu?.total === 1 ? ' core' : ' cores'} />
          <ResourceCard label="RAM" total={totals.memory} top={busiest(rows, 'memory')} warnAt={MEMORY_WARN} format={formatBytes} />
          <ResourceCard label="Disk" total={totals.disk} top={busiest(rows, 'disk')} warnAt={DISK_WARN} format={formatBytes} />
        </div>
        {notes.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{notes.join(' ')}</p>}
      </div>
      <NeedsAttention rows={rows} />
    </div>
  )
}

function ResourceCard({
  label,
  total,
  top,
  warnAt,
  format,
  unit = '',
}: {
  label: string
  total: Total | null
  top: Busiest | null
  warnAt: number
  format: (n: number) => string
  unit?: string
}) {
  const auto = useUIStore((s) => s.serverAutoRefresh)
  const high = !!top && top.percent >= warnAt
  return (
    <section aria-label={label} className="min-w-0 rounded-xl border border-border bg-card/40 px-5 py-4 @max-2xl:px-3 @max-2xl:py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium">
          {label} <span className="font-normal text-muted-foreground @max-2xl:hidden">· all servers</span>
        </h2>
        <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums @max-2xl:text-base">{total ? `${total.percent}%` : '–'}</span>
      </div>
      <div role="meter" aria-label={`${label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={total?.percent ?? 0} className="mt-3.5">
        <UsageBar percent={total?.percent ?? 0} className="h-1.5" fill={total && total.percent >= warnAt ? 'bg-amber-500' : 'bg-primary'} />
      </div>
      <div className="mt-2.5 flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground tabular-nums @max-2xl:hidden">
        {total ? (
          <>
            <span>
              {format(total.used)} of {format(total.total)}
              {unit} used
            </span>
            <span>
              {format(total.free)}
              {unit} free
            </span>
          </>
        ) : (
          <span>{auto ? 'No live data' : 'Monitoring is paused. Refresh to read the servers.'}</span>
        )}
      </div>
      {top && (
        <p className="mt-2 flex items-center gap-1.5 border-t border-border/60 pt-2 text-xs text-muted-foreground tabular-nums">
          {high && <TriangleAlert role="img" aria-label="Warning" className={`size-3.5 shrink-0 ${HEALTH_TEXT.warning}`} />}
          <span className="min-w-0 truncate" title={`Busiest: ${top.server.name} – ${top.percent}%`}>
            <span className="@max-2xl:hidden">Busiest: </span>
            <span className="text-foreground">{top.server.name}</span>
          </span>
          <span className="shrink-0">
            – <span className={high ? HEALTH_TEXT.warning : 'text-foreground'}>{top.percent}%</span>
          </span>
        </p>
      )}
    </section>
  )
}

function NeedsAttention({ rows }: { rows: Row[] }) {
  const offlineSince = useServersStore((s) => s.offlineSince)
  const failures = useServersStore((s) => s.failures)
  const lastRead = useServersStore((s) => s.lastRead)
  const updates = useServersStore((s) => s.updates)
  const auto = useUIStore((s) => s.serverAutoRefresh)
  const [compare, setCompare] = useState<Server[] | null>(null)
  const alerts = serverAlerts(rows, { offlineSince, failures, lastRead, updates })
  const unread = rows.filter((r) => !r.status).length
  const healthy = rows.every((r) => r.status?.state === 'online')
  return (
    <section aria-label="Needs attention" className="overflow-hidden rounded-xl border border-border bg-card/40">
      <h2 className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium">
        Needs attention
        {alerts.length > 0 && (
          <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] leading-none tabular-nums text-muted-foreground">{alerts.length}</span>
        )}
      </h2>
      {alerts.length === 0 ? (
        <p className="flex items-center gap-2.5 border-t border-border px-5 py-3 text-[13px] text-muted-foreground">
          {unread > 0 ? (
            auto ? 'Checking the servers…' : `${unread === rows.length ? 'No server' : 'Not every server'} has been checked. Monitoring is paused.`
          ) : (
            <>
              <CircleCheck className={`size-4 ${HEALTH_TEXT.online}`} aria-hidden />
              {healthy ? 'All servers are healthy. No issues require attention.' : 'No issues require attention.'}
            </>
          )}
        </p>
      ) : (
        <ul className="max-h-44 overflow-y-auto border-t border-border">
          {alerts.map((alert) => (
            <AlertRow key={alert.id} alert={alert} onCompare={() => setCompare(alert.servers)} />
          ))}
        </ul>
      )}
      {compare && <CompareDialog servers={compare} onClose={() => setCompare(null)} />}
    </section>
  )
}

const SEVERITY = {
  critical: { label: 'Critical', icon: CircleAlert, className: HEALTH_TEXT.offline },
  warning: { label: 'Warning', icon: TriangleAlert, className: HEALTH_TEXT.warning },
  info: { label: 'Information', icon: Info, className: 'text-primary' },
}

function AlertRow({ alert, onCompare }: { alert: Alert; onCompare: () => void }) {
  const { servers, severity, title, message, detail, action, actionLabel } = alert
  const [server] = servers
  const checking = useServersStore((s) => action === 'connect' && !!s.switching[server.id])
  const { select, openUpdates } = useServersStore.getState()
  const act = { connect: () => void connect(server), details: () => select(server.id), compare: onCompare, updates: () => openUpdates(null) }[action]
  const { label, icon: Icon, className } = SEVERITY[severity]
  const single = servers.length === 1
  return (
    <li className="flex items-center gap-3 border-b border-border px-5 py-1.5 text-[13px] last:border-b-0 hover:bg-muted/50">
      <Icon role="img" aria-label={label} className={`size-4 shrink-0 ${className}`} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
        <span className="max-w-full truncate font-medium">{title}</span>
        <span className="min-w-0 truncate text-muted-foreground" title={detail || message}>
          {message}
        </span>
      </div>
      {single ? (
        <button
          type="button"
          onClick={() => select(server.id)}
          className="max-w-40 shrink-0 truncate rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {server.name}
        </button>
      ) : (
        <span className="shrink-0 text-muted-foreground" title={servers.map((s) => s.name).join(', ')}>
          {plural(servers.length)}
        </span>
      )}
      <Button size="sm" variant="outline" aria-label={single ? `${actionLabel}: ${server.name}` : actionLabel} className="min-w-32 text-xs" disabled={checking} onClick={act}>
        {checking && <Spinner />}
        {actionLabel}
      </Button>
    </li>
  )
}
