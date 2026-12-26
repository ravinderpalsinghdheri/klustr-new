import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { LabeledField } from '@/features/servers/parts'
import { useDatabasesStore } from '@/store/databases'
import { dbApi, type Rule } from './api'
import { isEvent, metricLabel, METRICS, type Unit } from './format'

// Entered in units people think in.
const ENTRY: Partial<Record<Unit, { unit: string; factor: number }>> = {
  percent: { unit: '%', factor: 1 },
  bytes: { unit: 'GiB', factor: 1024 ** 3 },
  bps: { unit: 'MiB/s', factor: 1024 ** 2 },
  ms: { unit: 'ms', factor: 1 },
  seconds: { unit: 'seconds', factor: 1 },
  uptime: { unit: 'hours', factor: 3600 },
  rate: { unit: 'per second', factor: 1 },
  times: { unit: 'times', factor: 1 },
  number: { unit: '', factor: 1 },
}

const CHOICES = Object.keys(METRICS)
  .filter((m) => !isEvent(m))
  .map((id) => ({ id, label: metricLabel(id) }))
  .sort((a, b) => a.label.localeCompare(b.label))

export function RuleDialog({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const instances = useDatabasesStore((s) => s.instances)
  const [metric, setMetric] = useState(rule?.metric ?? 'disk_write_bps')
  const [name, setName] = useState(rule?.name ?? '')
  const event = isEvent(metric)
  const entry = ENTRY[METRICS[metric]?.unit ?? 'number'] ?? { unit: '', factor: 1 }
  const shown = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(Math.round((v / entry.factor) * 1000) / 1000))
  const [warning, setWarning] = useState(shown(rule?.warning))
  const [critical, setCritical] = useState(shown(rule?.critical))
  const [below, setBelow] = useState(rule?.below ?? false)
  const [lasts, setLasts] = useState(String(rule?.forSeconds ?? 60))
  const [cooldown, setCooldown] = useState(String((rule?.cooldownSeconds ?? 600) / 60))
  const [ids, setIds] = useState(rule?.instanceIds ?? [])
  const number = (text: string, factor = entry.factor) => {
    if (text.trim() === '') return null
    if (!Number.isFinite(Number(text))) throw new Error(`${text} is not a number`)
    return Number(text) * factor
  }
  const save = useMutation({
    mutationFn: async () => {
      await dbApi.saveRule({
        id: rule?.id ?? '',
        builtIn: rule?.builtIn ?? false,
        enabled: rule?.enabled ?? true,
        name: name.trim() || metricLabel(metric),
        metric,
        below,
        warning: event ? (rule?.warning ?? null) : number(warning),
        critical: event ? (rule?.critical ?? null) : number(critical),
        forSeconds: Math.round(number(lasts, 1) ?? 0),
        cooldownSeconds: Math.round((number(cooldown, 1) ?? 0) * 60),
        instanceIds: ids,
      })
      await useDatabasesStore.getState().load()
    },
    onSuccess: onClose,
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>{rule ? 'Edit alert rule' : 'Add alert rule'}</DialogTitle>
            <DialogDescription>Alerts show inside this application only.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <LabeledField label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={metricLabel(metric)} />
            </LabeledField>
            {!rule && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Metric</span>
                <OptionSelect label="Metric" options={CHOICES} value={metric} onChange={setMetric} />
              </div>
            )}
            {!event && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <LabeledField label={`Warning${entry.unit && ` (${entry.unit})`}`}>
                    <Input inputMode="decimal" value={warning} onChange={(e) => setWarning(e.target.value)} placeholder="None" />
                  </LabeledField>
                  <LabeledField label={`Critical${entry.unit && ` (${entry.unit})`}`}>
                    <Input inputMode="decimal" value={critical} onChange={(e) => setCritical(e.target.value)} placeholder="None" />
                  </LabeledField>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={below} onChange={() => setBelow(!below)} /> Alert when the value falls below
                </label>
              </>
            )}
            <div className="grid grid-cols-2 gap-3">
              <LabeledField label="Must last (seconds)">
                <Input inputMode="numeric" required value={lasts} onChange={(e) => setLasts(e.target.value)} />
              </LabeledField>
              <LabeledField label="Cooldown (minutes)" note="No new alert for the same thing within this time">
                <Input inputMode="numeric" required value={cooldown} onChange={(e) => setCooldown(e.target.value)} />
              </LabeledField>
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Databases</legend>
              <div className="max-h-36 overflow-y-auto rounded-md border border-border">
                <label className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm">
                  <Checkbox checked={ids.length === 0} onChange={() => setIds([])} /> All databases
                </label>
                {instances.map((i) => (
                  <label key={i.id} className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0">
                    <Checkbox checked={ids.includes(i.id)} onChange={() => setIds(ids.includes(i.id) ? ids.filter((x) => x !== i.id) : [...ids, i.id])} />
                    <span className="truncate">{i.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          {save.error && <ErrorBox message={String(save.error)} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Spinner />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
