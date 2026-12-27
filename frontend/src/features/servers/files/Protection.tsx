import { Input } from '@/components/ui/input'
import { LabeledField } from '../parts'

export function TypeName({ name, action = 'confirm', value, onChange }: { name: string; action?: string; value: string; onChange: (value: string) => void }) {
  return (
    <LabeledField label={`This server is protected. Type ${name} to ${action}.`}>
      <Input value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} />
    </LabeledField>
  )
}
