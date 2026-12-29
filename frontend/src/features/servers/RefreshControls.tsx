import { useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { SERVER_REFRESH_SECONDS } from '@/store/ui.persistence'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { formatReadTime } from './health'
import { OptionSelect } from './OptionSelect'
import { usePublicIP } from './publicIP'

const OPTIONS = SERVER_REFRESH_SECONDS.map((s) => ({
  id: String(s),
  label: s === 0 ? 'Off' : s < 60 ? `${s} Seconds` : s === 60 ? '1 Minute' : `${s / 60} Minutes`,
}))

// Compact is the button alone; the interval is set in All servers.
export function RefreshControls({ serverIds, compact }: { serverIds: string[]; compact?: boolean }) {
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
        title={`Refresh now. Last updated: ${formatReadTime(newest)}${seconds === 0 ? '. Auto refresh is off' : ''}`}
        disabled={disabled}
        onClick={refresh}
      >
        <RefreshCcw className={cn('size-4', refreshing && 'animate-spin')} />
      </Button>
    )
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      <span className="tabular-nums @max-xl:hidden">Last updated: {formatReadTime(newest)}</span>
      <span className="@max-xl:hidden">{seconds === 0 ? 'Auto refresh' : 'Refresh every'}</span>
      <OptionSelect
        label="Refresh interval"
        size="sm"
        className="w-28 text-xs text-foreground"
        options={OPTIONS}
        value={String(seconds)}
        onChange={(v) => setSeconds(Number(v))}
      />
      <Button
        size="sm"
        variant="ghost"
        className="gap-1.5 text-xs"
        disabled={disabled}
        onClick={refresh}
      >
        <RefreshCcw className={refreshing ? 'size-3 animate-spin' : 'size-3'} />
        Refresh Now
      </Button>
    </div>
  )
}
