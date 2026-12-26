import { OptionSelect } from '@/features/servers/OptionSelect'
import { useDatabasesStore } from '@/store/databases'
import { engineLabel } from './format'

export function InstancePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const instances = useDatabasesStore((s) => s.instances)
  return (
    <OptionSelect
      label="Database"
      size="sm"
      className="w-60 text-xs text-foreground"
      options={instances.map((i) => ({ id: i.id, label: `${i.name} · ${engineLabel(i.engine)}` }))}
      value={value}
      onChange={onChange}
    />
  )
}
