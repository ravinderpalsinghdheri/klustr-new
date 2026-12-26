import { Input } from '@/components/ui/input'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import { RANGES, type Range, type RangeId } from './useHistory'

const local = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

export function RangePicker({ range, onChange }: { range: Range; onChange: (range: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {range.id === 'custom' && (
        <>
          <Input type="datetime-local" aria-label="From" value={range.from} max={range.to} onChange={(e) => onChange({ ...range, from: e.target.value })} className="h-8 w-46 text-xs md:text-xs" />
          <Input type="datetime-local" aria-label="To" value={range.to} min={range.from} onChange={(e) => onChange({ ...range, to: e.target.value })} className="h-8 w-46 text-xs md:text-xs" />
        </>
      )}
      <SegmentedSwitch<RangeId>
        label="Period"
        options={RANGES.map(({ id, label }) => ({ id, label }))}
        value={range.id}
        onChange={(id) => onChange(id === 'custom' ? { id, from: local(Date.now() - 86_400_000), to: local(Date.now()) } : { id, from: '', to: '' })}
      />
    </div>
  )
}
