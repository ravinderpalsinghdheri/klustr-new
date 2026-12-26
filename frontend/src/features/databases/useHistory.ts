import { useCallback, useEffect, useMemo, useState } from 'react'
import { dbApi, type Cluster, type Instance, type Series } from './api'
import type { Line } from './chart'

export const RANGES = [
  { id: '1h', label: '1 h', seconds: 3_600 },
  { id: '6h', label: '6 h', seconds: 21_600 },
  { id: '24h', label: '24 h', seconds: 86_400 },
  { id: '7d', label: '7 d', seconds: 604_800 },
  { id: '30d', label: '30 d', seconds: 2_592_000 },
  { id: 'custom', label: 'Custom', seconds: 0 },
] as const
export type RangeId = (typeof RANGES)[number]['id']
export type Range = { id: RangeId; from: string; to: string }

export function bounds(range: Range, now = Date.now()): [from: number, to: number] {
  if (range.id === 'custom') return [Date.parse(range.from) / 1000, Date.parse(range.to) / 1000]
  const seconds = RANGES.find((r) => r.id === range.id)!.seconds
  const to = Math.floor(now / 1000)
  return [to - seconds, to]
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.\d+Z$/, 'Z')

export function useHistory(ids: string[], metrics: string[], range: Range) {
  const [data, setData] = useState<{ series: Series[]; from: number; to: number } | null>(null)
  const [error, setError] = useState('')
  const key = JSON.stringify([ids, metrics, range])
  const load = useCallback(async () => {
    const [i, m, r] = JSON.parse(key) as [string[], string[], Range]
    const [from, to] = bounds(r)
    if (!(from < to)) throw new Error('Choose a start that lies before the end.')
    const series = i.length ? await dbApi.history(i, m, iso(from), iso(to)) : []
    return { series, from, to }
  }, [key])
  useEffect(() => {
    let gone = false
    let busy = false
    const read = () => {
      // A long period can take longer to read than the time between two.
      if (busy) return
      busy = true
      load()
        .then((d) => {
          if (gone) return
          setData(d)
          setError('')
        })
        .catch((e) => !gone && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          busy = false
        })
    }
    read()
    const custom = (JSON.parse(key) as [unknown, unknown, Range])[2].id === 'custom'
    const timer = custom ? undefined : window.setInterval(read, 15_000)
    return () => {
      gone = true
      window.clearInterval(timer)
    }
  }, [key, load])
  return { data, error }
}

export type Entity = { id: string; label: string; members: string[] }

export function entitiesOf(instances: Instance[], clusters: Cluster[]): Entity[] {
  return [
    ...instances.map((i) => ({ id: i.id, label: i.name, members: [i.id] })),
    ...clusters.map((c) => ({ id: `cluster:${c.id}`, label: `${c.name} (cluster)`, members: c.nodes.flatMap((n) => (n.instanceId ? [n.instanceId] : [])) })),
  ]
}

const SUMMED = new Set(['qps', 'tps', 'connections', 'disk_read_bps', 'disk_write_bps', 'net_rx_bps', 'net_tx_bps', 'size_bytes', 'wal_bytes', 'errors_ps'])

// One line per entity. That of a cluster is the sum of its members for what
// adds up, the largest for the lag, and else the average.
export function linesFor(entities: Entity[], metric: string, series: Series[]): Line[] {
  return entities.map((e) => {
    const own = series.filter((s) => s.metric === metric && e.members.includes(s.instanceId))
    if (own.length === 1) return { id: e.id, label: e.label, points: own[0].points }
    // Members read at different intervals have different steps.
    const step = Math.max(1, ...own.map((s) => (s.points.length > 1 ? s.points[1].time - s.points[0].time : 1)))
    const buckets = new Map<number, Map<string, number[]>>()
    for (const s of own) {
      for (const p of s.points) {
        const at = Math.floor(p.time / step) * step
        const bucket = buckets.get(at) ?? new Map<string, number[]>()
        buckets.set(at, bucket)
        if (p.value !== null) bucket.set(s.instanceId, [...(bucket.get(s.instanceId) ?? []), p.value])
      }
    }
    const points = [...buckets.entries()]
      .sort(([a], [b]) => a - b)
      .map(([time, bucket]) => {
        const values = [...bucket.values()].map((v) => v.reduce((a, b) => a + b, 0) / v.length)
        if (!values.length) return { time, value: null }
        if (metric === 'replication_lag_s') return { time, value: Math.max(...values) }
        const sum = values.reduce((a, b) => a + b, 0)
        return { time, value: SUMMED.has(metric) ? sum : sum / values.length }
      })
    return { id: e.id, label: e.label, points }
  })
}

export function useEntities(instances: Instance[], clusters: Cluster[]) {
  return useMemo(() => entitiesOf(instances, clusters), [instances, clusters])
}
