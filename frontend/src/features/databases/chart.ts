import type { Unit } from './format'

export type Line = { id: string; label: string; points: { time: number; value: number | null }[] }

// Checked for color blindness on both backgrounds. A line keeps the color of
// its place in the list; there are no more places than colors.
export const LINE_COLORS = [
  { stroke: 'stroke-[#257de0] dark:stroke-[#338ced]', bg: 'bg-[#257de0] dark:bg-[#338ced]', fill: 'fill-[#257de0] dark:fill-[#338ced]' },
  { stroke: 'stroke-[#f47230] dark:stroke-[#e76624]', bg: 'bg-[#f47230] dark:bg-[#e76624]', fill: 'fill-[#f47230] dark:fill-[#e76624]' },
  { stroke: 'stroke-[#00b894] dark:stroke-[#00a888]', bg: 'bg-[#00b894] dark:bg-[#00a888]', fill: 'fill-[#00b894] dark:fill-[#00a888]' },
  { stroke: 'stroke-[#f2a600] dark:stroke-[#d28e05]', bg: 'bg-[#f2a600] dark:bg-[#d28e05]', fill: 'fill-[#f2a600] dark:fill-[#d28e05]' },
  { stroke: 'stroke-[#ee7fac] dark:stroke-[#e24d8b]', bg: 'bg-[#ee7fac] dark:bg-[#e24d8b]', fill: 'fill-[#ee7fac] dark:fill-[#e24d8b]' },
  { stroke: 'stroke-[#008a17] dark:stroke-[#0aac23]', bg: 'bg-[#008a17] dark:bg-[#0aac23]', fill: 'fill-[#008a17] dark:fill-[#0aac23]' },
  { stroke: 'stroke-[#6a4ce2] dark:stroke-[#9887ef]', bg: 'bg-[#6a4ce2] dark:bg-[#9887ef]', fill: 'fill-[#6a4ce2] dark:fill-[#9887ef]' },
  { stroke: 'stroke-[#ec4647] dark:stroke-[#eb6263]', bg: 'bg-[#ec4647] dark:bg-[#eb6263]', fill: 'fill-[#ec4647] dark:fill-[#eb6263]' },
]
export const MAX_LINES = LINE_COLORS.length

export function niceMax(max: number, unit: Unit): number {
  if (max <= 0) return 1
  if (unit === 'percent') return max <= 5 ? 5 : max <= 10 ? 10 : max <= 25 ? 25 : max <= 50 ? 50 : max <= 100 ? 100 : Math.ceil(max / 50) * 50
  const base = unit === 'bytes' || unit === 'bps' ? 1024 ** Math.floor(Math.log(max) / Math.log(1024)) : 1
  const scaled = max / base
  const power = 10 ** Math.floor(Math.log10(scaled))
  const step = [1, 2, 4, 5, 8, 10].find((s) => s * power >= scaled) ?? 10
  return step * power * base
}

// Runs of measured points. A gap in the readings stays one.
export function segments(points: Line['points'], x: (t: number) => number, y: (v: number) => number): string[] {
  const out: string[] = []
  let run: string[] = []
  const end = () => {
    // A lone point gets a line of no length, which the round cap makes a dot.
    if (run.length) out.push(`M${run.join('L')}${run.length === 1 ? `L${run[0]}` : ''}`)
    run = []
  }
  for (const p of points) {
    if (p.value === null) end()
    else run.push(`${x(p.time).toFixed(1)},${y(p.value).toFixed(1)}`)
  }
  end()
  return out
}
