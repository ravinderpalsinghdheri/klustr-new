import type { ClusterNode } from './api'

export const WIDTH = 190
export const HEIGHT = 84
const GAP = 16
const ROW_GAP = 44

export type Placed = { node: ClusterNode; x: number; y: number }

// Rows from the top: sentinels, what nothing feeds, then what those feed.
export function layout(nodes: ClusterNode[], width: number): { placed: Placed[]; height: number; width: number } {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const depth = (n: ClusterNode) => {
    let d = 0
    const seen = new Set([n.id])
    for (let up = byId.get(n.upstream); up && !seen.has(up.id); up = byId.get(up.upstream)) {
      seen.add(up.id)
      d++
    }
    return d
  }
  const sentinels = nodes.filter((n) => n.role === 'sentinel')
  const rest = nodes.filter((n) => n.role !== 'sentinel')
  const levels: ClusterNode[][] = sentinels.length ? [sentinels] : []
  const order = new Map<string, number>()
  for (let d = 0, left = rest.length; left > 0; d++) {
    const level = rest.filter((n) => depth(n) === d)
    // Under what feeds them, so that the lines cross less.
    level.sort((a, b) => (order.get(a.upstream) ?? 0) - (order.get(b.upstream) ?? 0) || a.name.localeCompare(b.name))
    level.forEach((n, i) => order.set(n.id, i))
    levels.push(level)
    left -= level.length
  }
  const perRow = Math.max(1, Math.floor((width + GAP) / (WIDTH + GAP)))
  const placed: Placed[] = []
  let y = 0
  for (const level of levels) {
    for (let i = 0; i < level.length; i += perRow) {
      const row = level.slice(i, i + perRow)
      const start = Math.max(0, (width - row.length * (WIDTH + GAP) + GAP) / 2)
      row.forEach((node, j) => placed.push({ node, x: start + j * (WIDTH + GAP), y }))
      y += HEIGHT + (i + perRow < level.length ? GAP : ROW_GAP)
    }
  }
  return { placed, height: Math.max(0, y - ROW_GAP), width: Math.max(width, WIDTH) }
}
