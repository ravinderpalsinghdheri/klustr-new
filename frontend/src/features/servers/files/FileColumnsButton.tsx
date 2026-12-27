import { Columns3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { ALL_COLUMNS, shownColumns, useFileColumns, type ColumnSide, type Preset } from '@/store/fileColumns'
import { columnLabel } from './fileColumns'

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'compact', label: 'Compact' },
  { id: 'custom', label: 'Custom' },
]

export function FileColumnsButton({ side, place }: { side: ColumnSide; place: string }) {
  const layout = useFileColumns((s) => s[side])
  const { setPreset, toggle, setRemember, reset } = useFileColumns.getState()
  const shown = shownColumns(layout)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          title="Columns"
          className="text-xs data-[state=open]:border-primary! data-[state=open]:bg-primary/20!"
        >
          <Columns3 />
          <span className="@max-[30rem]:sr-only">Columns</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={`Columns for ${place}`} className="w-60 gap-3 p-3 text-xs">
        <h3 className="truncate font-semibold">Columns for {place}</h3>
        <div role="group" aria-label="Preset" className="grid grid-cols-3 rounded-md border border-border bg-background p-0.5">
          {PRESETS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={layout.preset === id}
              onClick={() => setPreset(side, id)}
              className={cn(
                'rounded-sm py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring',
                layout.preset === id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <ul className="grid gap-0.5">
          {ALL_COLUMNS.map((id) => (
            <li key={id}>
              <label className={cn('flex items-center gap-2.5 rounded-sm py-1', id === 'name' ? 'cursor-default' : 'cursor-pointer hover:bg-muted/50')}>
                <Checkbox checked={shown.includes(id)} disabled={id === 'name'} onChange={() => toggle(side, id)} />
                {columnLabel(id)}
                {id === 'name' && <span className="ml-auto text-muted-foreground">Always shown</span>}
              </label>
            </li>
          ))}
        </ul>
        <div className="grid gap-2.5 border-t border-border pt-3">
          <label className="flex cursor-pointer items-center gap-2.5" title="Keeps the columns, their order, widths and sorting after a restart">
            <Checkbox checked={layout.remember} onChange={(e) => setRemember(side, e.target.checked)} />
            Remember my layout
          </label>
          <Button variant="outline" size="sm" className="text-xs" onClick={() => reset(side)}>
            Reset to default layout
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
