// A usage level in the colors every usage bar of the app shares.
export function UsageBar({
  percent,
  className = 'h-2',
  fill,
}: {
  percent: number
  className?: string
  // One color for every level, for a total that is no warning by itself.
  fill?: string
}) {
  const value = Math.max(0, Math.min(100, percent))
  return (
    <div className={`relative overflow-hidden rounded-sm bg-muted/40 ${className}`}>
      <div className={`absolute inset-y-0 left-0 ${fill ?? usageColor(value)}`} style={{ width: `${value}%` }} />
    </div>
  )
}

function usageColor(percent: number): string {
  if (percent >= 90) return 'bg-destructive'
  if (percent >= 70) return 'bg-amber-500'
  return 'bg-emerald-500'
}
