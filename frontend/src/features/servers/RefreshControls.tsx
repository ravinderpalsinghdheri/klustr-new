import { useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { SERVER_REFRESH_SECONDS } from '@/store/ui.persistence'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { formatReadTime, HEALTH_TEXT } from './health'
import { OptionSelect } from './OptionSelect'
import { usePublicIP } from './publicIP'

const OPTIONS = SERVER_REFRESH_SECONDS.map((s) => ({
  id: String(s),
  label: s < 60 ? `${s} Seconds` : s === 60 ? '1 Minute' : `${s / 60} Minutes`,
}))

// Compact is the button alone; the rest is set in All servers.
export function RefreshControls({ serverIds, compact }: { serverIds: string[]; compact?: boolean }) {
  const auto = useUIStore((s) => s.serverAutoRefresh)
  const setAuto = useUIStore((s) => s.setServerAutoRefresh)
  const seconds = useUIStore((s) => s.serverRefreshSeconds)
  const setSeconds = useUIStore((s) => s.setServerRefreshSeconds)
  const lastRead = useServersStore((s) => s.lastRead)
  const [refreshing, setRefreshing] = useState(false)
  const newest = serverIds.map((id) => lastRead[id] ?? '').sort().at(-1) ?? ''
  const refresh = () => {
    setRefreshing(true)
    // Refreshing also asks again for this computer's public IP.
    void Promise.all([useServersStore.getState().checkAll(), usePublicIP.getState().load(true)]).finally(() => setRefreshing(false))
  }
  const disabled = refreshing || serverIds.length === 0
  if (compact)
    return (
      <Button
        size="icon-lg"
        variant="ghost"
        className="text-muted-foreground"
        aria-label="Refresh Now"
        title={`Refresh now. Last updated: ${formatReadTime(newest)}${auto ? '' : '. Monitoring is paused'}`}
        disabled={disabled}
        onClick={refresh}
      >
        <RefreshCcw className={cn('size-4', refreshing && 'animate-spin')} />
      </Button>
    )
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground @max-4xl:order-last @max-4xl:w-full @max-4xl:gap-x-3',
        !auto && '@max-[68rem]:order-last @max-[68rem]:w-full',
      )}
    >
      <span role="status" className="tabular-nums">
        {!auto && <span className={cn('font-medium', HEALTH_TEXT.warning)}>Monitoring Paused · </span>}
        Last Updated: {formatReadTime(newest)}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={auto}
        title={auto ? 'Turn off to stop all monitoring' : 'Turn on to read the servers again and again'}
        onClick={() => setAuto(!auto)}
        className="inline-flex items-center gap-2 rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        Auto Refresh
        <span aria-hidden className={cn('inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors', auto ? 'bg-primary' : 'bg-muted-foreground/30')}>
          <span className={cn('size-3 rounded-full bg-white shadow-sm transition-transform', auto ? 'translate-x-3.5' : 'translate-x-0.5')} />
        </span>
      </button>
      <OptionSelect
        label="Refresh interval"
        className="h-9 w-32 text-[13px] text-foreground"
        options={OPTIONS}
        value={String(seconds)}
        onChange={(v) => setSeconds(Number(v))}
      />
      <Button size="lg" variant="outline" className="gap-2 px-3.5 text-[13px] text-foreground" disabled={disabled} onClick={refresh}>
        <RefreshCcw className={refreshing ? 'animate-spin' : undefined} />
        Refresh
      </Button>
    </div>
  )
}
