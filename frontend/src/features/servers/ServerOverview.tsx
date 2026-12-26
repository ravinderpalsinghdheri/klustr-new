import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { UsageBar } from '@/features/_shared/UsageBar'
import { useServersStore } from '@/store/servers'
import { connect } from './connect'
import { formatBytes, HEALTH_TEXT } from './health'
import { formatCores, resourceTotals, serverAlerts, type Alert, type Total } from './overview'
import { SectionHeading } from './parts'
import { RefreshControls } from './RefreshControls'
import type { Row } from './serverCells'

// The resources of the listed servers together, and what needs attention.
export function ServerOverview({ rows }: { rows: Row[] }) {
  const offlineSince = useServersStore((s) => s.offlineSince)
  const totals = resourceTotals(rows.map((r) => r.status))
  const alerts = serverAlerts(rows, offlineSince)
  const plural = (n: number) => `${n} server${n === 1 ? '' : 's'}`
  return (
    <div className="shrink-0 space-y-3 border-b border-border p-4">
      <SectionHeading>Infrastructure Resource Utilization</SectionHeading>
      <div className="grid grid-cols-3 gap-3">
        <ResourceCard label="CPU" total={totals.cpu} format={formatCores} unit={totals.cpu?.total === 1 ? ' core' : ' cores'} />
        <ResourceCard label="RAM" total={totals.memory} format={formatBytes} />
        <ResourceCard label="Disk" total={totals.disk} format={formatBytes} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
        <p>
          Live totals from {totals.counted} of {plural(rows.length)}.
          {totals.excluded > 0 && ` ${plural(totals.excluded)} not connected, left out.`}
          {totals.checking > 0 && ` ${plural(totals.checking)} still being checked.`}
        </p>
        <RefreshControls serverIds={rows.map((r) => r.server.id)} />
      </div>
      <section aria-label="Active alerts" className="overflow-hidden rounded-md border border-border bg-card/40">
        <div className="flex items-center gap-2 px-4 py-2">
          <SectionHeading>Active alerts &amp; warnings</SectionHeading>
          {alerts.length > 0 && <span className="text-xs tabular-nums text-muted-foreground">{alerts.length}</span>}
        </div>
        {alerts.length === 0 ? (
          <p className="flex items-center gap-2 border-t border-border px-4 py-2 text-xs text-muted-foreground">
            {totals.checking === rows.length ? (
              'Checking the servers…'
            ) : (
              <>
                <CircleCheck className={`size-3.5 ${HEALTH_TEXT.online}`} aria-hidden />
                No active alerts
              </>
            )}
          </p>
        ) : (
          <ul className="max-h-40 overflow-y-auto border-t border-border">
            {alerts.map((alert) => (
              <AlertRow key={alert.id} alert={alert} />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function ResourceCard({
  label,
  total,
  format,
  unit = '',
}: {
  label: string
  total: Total | null
  format: (n: number) => string
  unit?: string
}) {
  const used = total && `${format(total.used)} of ${format(total.total)}${unit} used`
  const free = total && `${format(total.free)}${unit} free`
  return (
    <section
      aria-label={label}
      title={total ? `${used}, ${free}` : undefined}
      className="min-w-0 rounded-md border border-border bg-card/40 p-4 @max-xl:p-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <SectionHeading>{label}</SectionHeading>
        <span className="text-xl leading-none font-semibold tabular-nums @max-xl:text-sm">
          {total ? `${total.percent}%` : '–'}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${label} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={total?.percent ?? 0}
        className="mt-3"
      >
        <UsageBar percent={total?.percent ?? 0} fill="bg-primary" />
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground tabular-nums @max-xl:hidden">
        {total ? (
          <>
            <span>{used}</span>
            <span>{free}</span>
          </>
        ) : (
          <span>No live data</span>
        )}
      </div>
    </section>
  )
}

function AlertRow({ alert }: { alert: Alert }) {
  const { server, severity, message, detail, action, actionLabel } = alert
  const checking = useServersStore((s) => !!s.switching[server.id])
  const open = () => useServersStore.getState().select(server.id)
  const critical = severity === 'critical'
  const Icon = critical ? CircleAlert : TriangleAlert
  return (
    <li className="flex items-center gap-3 border-b border-border px-4 py-1.5 text-sm last:border-b-0 hover:bg-muted/50">
      <Icon
        role="img"
        aria-label={critical ? 'Critical' : 'Warning'}
        className={`size-4 shrink-0 ${critical ? HEALTH_TEXT.offline : HEALTH_TEXT.warning}`}
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
        <button
          type="button"
          onClick={open}
          className="max-w-full truncate rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {server.name}
        </button>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={detail || message}>
          {message}
        </span>
      </div>
      <Button
        size="xs"
        variant="outline"
        aria-label={`${actionLabel}: ${server.name}`}
        disabled={action === 'connect' && checking}
        onClick={() => (action === 'connect' ? void connect(server) : open())}
      >
        {action === 'connect' && checking && <Spinner />}
        {actionLabel}
      </Button>
    </li>
  )
}
