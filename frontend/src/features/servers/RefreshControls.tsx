import { useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SERVER_REFRESH_SECONDS } from '@/store/ui.persistence'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { formatReadTime } from './health'
import { OptionSelect } from './OptionSelect'
import { usePublicIP } from './publicIP'

const OPTIONS = SERVER_REFRESH_SECONDS.map((s) => ({
  id: String(s),
  label: s < 60 ? `${s} Seconds` : s === 60 ? '1 Minute' : `${s / 60} Minutes`,
}))

export function RefreshControls({ serverIds }: { serverIds: string[] }) {
  const seconds = useUIStore((s) => s.serverRefreshSeconds)
  const setSeconds = useUIStore((s) => s.setServerRefreshSeconds)
  const lastRead = useServersStore((s) => s.lastRead)
  const [refreshing, setRefreshing] = useState(false)
  const newest = serverIds.map((id) => lastRead[id] ?? '').sort().at(-1) ?? ''
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      <span className="tabular-nums @max-xl:hidden">Last updated: {formatReadTime(newest)}</span>
      <span className="@max-xl:hidden">Refresh every</span>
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
        disabled={refreshing || serverIds.length === 0}
        onClick={() => {
          setRefreshing(true)
          // Refreshing also asks again for this computer's public IP.
          void Promise.all([useServersStore.getState().checkAll(), usePublicIP.getState().load(true)]).finally(() => setRefreshing(false))
        }}
      >
        <RefreshCcw className={refreshing ? 'size-3 animate-spin' : 'size-3'} />
        Refresh Now
      </Button>
    </div>
  )
}
