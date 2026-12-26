import { useDatabasesStore } from '@/store/databases'
import { useElementWidth } from '@/features/_shared/useElementWidth'
import { cn } from '@/lib/utils'
import type { Cluster } from './api'
import { formatUnit, healthMeta, roleLabel, TONE_DOT, TONE_TEXT } from './format'
import { HEIGHT, layout, WIDTH } from './topologyLayout'

export function Topology({ cluster }: { cluster: Cluster }) {
  const { attach, width } = useElementWidth<HTMLDivElement>()
  const open = useDatabasesStore((s) => s.open)
  const status = useDatabasesStore((s) => s.status)
  const { placed, height, width: full } = layout(cluster.nodes, width)
  const at = new Map(placed.map((p) => [p.node.id, p]))
  return (
    <div ref={attach} className="overflow-x-auto">
      {width > 0 && (
        <div className="relative" style={{ height, width: full }}>
          <svg aria-hidden width={full} height={height} className="absolute inset-0">
            {placed.map(({ node, x, y }) => {
              const up = at.get(node.upstream)
              if (!up) return null
              const [x1, y1, x2, y2] = [up.x + WIDTH / 2, up.y + HEIGHT, x + WIDTH / 2, y]
              const broken = healthMeta(node.health).tone === 'bad' || healthMeta(up.node.health).tone === 'bad'
              return (
                <path
                  key={node.id}
                  d={`M${x1},${y1}C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`}
                  fill="none"
                  strokeWidth={2}
                  strokeDasharray={broken ? '4 5' : undefined}
                  className={broken ? 'stroke-destructive' : 'stroke-primary/60'}
                />
              )
            })}
          </svg>
          {placed.map(({ node, x, y }) => {
            const meta = healthMeta(node.health)
            const cpu = status[node.instanceId]?.metrics?.cpu_pct
            const body = (
              <>
                <span className="flex items-center gap-1.5">
                  <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TONE_DOT[meta.tone])} />
                  <span className="truncate text-xs font-medium">{node.name}</span>
                </span>
                <span className="flex justify-between gap-2 text-[11px]">
                  <span className="text-muted-foreground">{roleLabel(node.role)}</span>
                  <span className={TONE_TEXT[meta.tone]}>{meta.label}</span>
                </span>
                <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                  {[
                    node.lagSeconds !== null && `Lag ${formatUnit(node.lagSeconds, 'seconds')}`,
                    cpu !== undefined && `CPU ${formatUnit(cpu, 'percent')}`,
                    !node.instanceId && 'Not monitored itself',
                  ]
                    .filter(Boolean)
                    .join(' · ') || node.detail || node.addr}
                </span>
              </>
            )
            const className = 'absolute flex flex-col justify-center gap-1 rounded-md border bg-card px-3 text-left shadow-sm'
            const box = { left: x, top: y, width: WIDTH, height: HEIGHT }
            const title = [node.addr, node.detail, node.state].filter(Boolean).join('\n')
            return node.instanceId ? (
              <button
                key={node.id}
                type="button"
                title={title}
                style={box}
                onClick={() => open(node.instanceId, 'metrics')}
                className={cn(className, 'border-border outline-none hover:border-primary focus-visible:ring-2 focus-visible:ring-ring')}
              >
                {body}
              </button>
            ) : (
              <div key={node.id} title={title} style={box} className={cn(className, 'border-dashed border-border')}>
                {body}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
