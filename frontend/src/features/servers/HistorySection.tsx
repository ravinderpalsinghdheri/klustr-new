import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Section } from '@/features/_shared/DetailPrimitives'
import { LineChart } from '@/features/databases/LineChart'
import type { Unit } from '@/features/databases/format'
import { api, type ServersHistoryInfo as HistoryInfo, type ServersMetricSeries as MetricSeries } from '@/lib/api'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { formatBytes } from './health'
import { OptionSelect } from './OptionSelect'
import { SegmentedSwitch } from './SegmentedSwitch'

const RANGES = [
  { id: '1', label: '1 h' },
  { id: '24', label: '24 h' },
  { id: '168', label: '7 d' },
  { id: '720', label: '30 d' },
]

const CHARTS: { title: string; unit: Unit; lines: { id: string; label: string }[] }[] = [
  { title: 'CPU', unit: 'percent', lines: [{ id: 'cpu', label: 'CPU' }] },
  { title: 'RAM', unit: 'percent', lines: [{ id: 'memory', label: 'RAM' }] },
  { title: 'Disk', unit: 'percent', lines: [{ id: 'disk', label: 'Disk' }] },
  { title: 'Load average', unit: 'number', lines: [{ id: 'load', label: 'Load' }] },
  { title: 'Disk traffic', unit: 'bps', lines: [{ id: 'disk_read', label: 'Read' }, { id: 'disk_write', label: 'Write' }] },
]

// What was read of a server before, as kept on this computer.
export function HistorySection({ serverId }: { serverId: string }) {
  const [hours, setHours] = useState('1')
  const [info, setInfo] = useState<HistoryInfo | null>(null)
  const [data, setData] = useState<{ hours: string; series: MetricSeries[] } | null>(null)
  const [error, setError] = useState('')
  const every = useUIStore((s) => s.serverRefreshSeconds)
  // The charts grow by the minute, and only while the server is read.
  const minute = useServersStore((s) => s.lastRead[serverId]?.slice(0, 16))

  useEffect(() => {
    let gone = false
    Promise.all([api.getServerHistory(serverId, Number(hours), every), api.getServerHistoryInfo()])
      .then(([series, info]) => {
        if (gone) return
        setData({ hours, series })
        setInfo(info)
        setError('')
      })
      .catch((e) => !gone && setError(String(e)))
    return () => {
      gone = true
    }
  }, [serverId, hours, every, minute])

  const keep = (days: string) =>
    api
      .setServerHistoryDays(Number(days))
      .then(() => api.getServerHistoryInfo())
      .then(setInfo)
      .catch((e) => toast.error('The history setting was not changed', { description: String(e) }))

  const times = data?.series[0]?.points ?? []
  const from = times[0]?.time ?? 0
  const to = times.at(-1)?.time ?? 1
  const measured = data?.series.some((s) => s.points.some((p) => p.value !== null))
  return (
    <Section title="History">
      <div className="space-y-3">
        <SegmentedSwitch label="Period" options={RANGES} value={hours} onChange={setHours} />
        {error ? (
          <p className="text-xs text-muted-foreground">{error}</p>
        ) : data && !measured ? (
          <p className="text-xs text-muted-foreground">Nothing was read in this period.</p>
        ) : (
          data && (
            <div className="@container">
              <div className="grid gap-3 @2xl:grid-cols-2">
                {CHARTS.map(({ title, unit, lines }) => (
                  <LineChart
                    key={title}
                    title={title}
                    unit={unit}
                    height={110}
                    from={from}
                    to={to}
                    note="Nothing was read in this period."
                    lines={lines.map((l) => ({ ...l, points: data.series.find((s) => s.metric === l.id)?.points ?? [] }))}
                  />
                ))}
              </div>
            </div>
          )
        )}
        {info?.choices && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            Keep for
            <OptionSelect
              label="Keep the history of all servers for"
              size="sm"
              className="w-24 text-xs text-foreground"
              options={info.choices.map((d) => ({ id: String(d), label: d === 1 ? '1 day' : `${d} days` }))}
              value={String(info.days)}
              onChange={(days) => void keep(days)}
            />
            <span>
              Only on this computer, for all servers. {formatBytes(info.bytes)} of at most {formatBytes(info.maxBytes)}.
            </span>
          </div>
        )}
      </div>
    </Section>
  )
}
