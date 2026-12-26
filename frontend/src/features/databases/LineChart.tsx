import { useMemo, useState } from 'react'
import { useElementWidth } from '@/features/_shared/useElementWidth'
import { cn } from '@/lib/utils'
import { LINE_COLORS, niceMax, segments, type Line } from './chart'
import { formatUnit, type Unit } from './format'

const LEFT = 60
const RIGHT = 10
const TOP = 8
const BOTTOM = 18

function timeLabel(seconds: number, span: number): string {
  const at = new Date(seconds * 1000)
  if (span > 2 * 86_400) return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function LineChart({
  title,
  unit,
  lines,
  from,
  to,
  height = 150,
  note,
}: {
  title: string
  unit: Unit
  lines: Line[]
  from: number
  to: number
  height?: number
  // Shown when nothing was measured.
  note?: string
}) {
  const { attach, width } = useElementWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const measured = lines.some((l) => l.points.some((p) => p.value !== null))
  const max = useMemo(() => niceMax(Math.max(0, ...lines.flatMap((l) => l.points.map((p) => p.value ?? 0))), unit), [lines, unit])
  const inner = Math.max(1, width - LEFT - RIGHT)
  const plot = height - TOP - BOTTOM
  const x = (t: number) => LEFT + ((t - from) / Math.max(1, to - from)) * inner
  const y = (v: number) => TOP + plot - (v / max) * plot
  const times = useMemo(() => [...new Set(lines.flatMap((l) => l.points.map((p) => p.time)))].sort((a, b) => a - b), [lines])
  const at = hover === null ? null : times.reduce((best, t) => (Math.abs(t - hover) < Math.abs(best - hover) ? t : best), times[0])
  const ticks = Math.max(2, Math.min(6, Math.floor(inner / 90)))
  const newest = lines.map((l) => l.points.filter((p) => p.value !== null).at(-1)?.value ?? null)

  return (
    <figure className="min-w-0 rounded-md border border-border bg-card/40 p-3">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="truncate text-xs font-medium">{title}</span>
        {lines.length === 1 && newest[0] !== null && (
          <span className="text-xs text-muted-foreground tabular-nums">{formatUnit(newest[0], unit)}</span>
        )}
      </figcaption>
      <div ref={attach} className="relative mt-2" style={{ height }}>
        {!measured ? (
          <p className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {note || 'N/A. Nothing was measured in this period.'}
          </p>
        ) : (
          width > 0 && (
            <svg
              width={width}
              height={height}
              role="img"
              aria-label={`${title}: ${lines.map((l, i) => `${l.label} ${newest[i] === null ? 'N/A' : formatUnit(newest[i], unit)}`).join(', ')}`}
              onPointerMove={(e) => {
                const px = e.clientX - e.currentTarget.getBoundingClientRect().left
                setHover(px < LEFT ? null : from + ((px - LEFT) / inner) * (to - from))
              }}
              onPointerLeave={() => setHover(null)}
            >
              {[0, 0.5, 1].map((f) => (
                <g key={f}>
                  <line x1={LEFT} x2={width - RIGHT} y1={y(max * f)} y2={y(max * f)} className="stroke-border" strokeWidth={1} />
                  <text x={LEFT - 6} y={y(max * f) + 3} textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">
                    {formatUnit(max * f, unit)}
                  </text>
                </g>
              ))}
              {Array.from({ length: ticks }, (_, i) => {
                const t = from + ((i + 0.5) / ticks) * (to - from)
                return (
                  <text key={i} x={x(t)} y={height - 4} textAnchor="middle" className="fill-muted-foreground text-[10px] tabular-nums">
                    {timeLabel(t, to - from)}
                  </text>
                )
              })}
              {lines.map((l, i) =>
                segments(l.points, x, y).map((d, j) => (
                  <path key={`${l.id}-${j}`} d={d} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={LINE_COLORS[i].stroke} />
                )),
              )}
              {at !== null && (
                <>
                  <line x1={x(at)} x2={x(at)} y1={TOP} y2={TOP + plot} className="stroke-muted-foreground/60" strokeWidth={1} />
                  {lines.map((l, i) => {
                    const v = l.points.find((p) => p.time === at)?.value
                    return v === null || v === undefined ? null : (
                      <circle key={l.id} cx={x(at)} cy={y(v)} r={4} strokeWidth={2} className={cn(LINE_COLORS[i].fill, 'stroke-card')} />
                    )
                  })}
                </>
              )}
            </svg>
          )
        )}
        {measured && at !== null && (
          <div
            className="pointer-events-none absolute top-0 z-20 max-w-64 rounded-md border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-md"
            style={x(at) > width / 2 ? { right: width - x(at) + 10 } : { left: x(at) + 10 }}
          >
            <p className="text-muted-foreground tabular-nums">{new Date(at * 1000).toLocaleString()}</p>
            {lines.map((l, i) => {
              const v = l.points.find((p) => p.time === at)?.value ?? null
              return (
                <p key={l.id} className="flex items-center gap-1.5">
                  <span aria-hidden className={cn('h-0.5 w-3 shrink-0 rounded', LINE_COLORS[i].bg)} />
                  <span className="truncate">{l.label}</span>
                  <span className="ml-auto pl-2 font-medium tabular-nums">{v === null ? 'N/A' : formatUnit(v, unit)}</span>
                </p>
              )
            })}
          </div>
        )}
      </div>
      {lines.length > 1 && <Legend labels={lines.map((l) => l.label)} />}
    </figure>
  )
}

function Legend({ labels }: { labels: string[] }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
      {labels.map((label, i) => (
        <li key={i} className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className={cn('h-0.5 w-3 shrink-0 rounded', LINE_COLORS[i].bg)} />
          <span className="max-w-40 truncate">{label}</span>
        </li>
      ))}
    </ul>
  )
}
