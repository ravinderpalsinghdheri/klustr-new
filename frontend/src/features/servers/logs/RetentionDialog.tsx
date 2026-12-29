import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import type { AuditRetention, AuditRetentionPreview } from '@/lib/api.generated'
import { OptionSelect } from '../OptionSelect'
import { ConfirmDialog, LabeledField } from '../parts'
import { ADMIN_ACTION_LABEL, formatDate, formatDateTime, label } from './format'
import { useLoad } from './useAccessHistory'

const PERIODS = [
  { id: '0', label: 'Keep every session' },
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: '90', label: '90 days' },
  { id: '180', label: '180 days' },
  { id: '365', label: '1 year' },
  { id: '730', label: '2 years' },
  { id: 'custom', label: 'Custom…' },
]
const MAX_DAYS = 3650

const loadPolicy = () => api.accessRetention()
const loadTrail = () => api.accessAdminTrail()

function PolicyForm({ saved, onClose }: { saved: AuditRetention; onClose: () => void }) {
  const [policy, setPolicy] = useState<AuditRetention>(saved)
  const [preview, setPreview] = useState<AuditRetentionPreview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState('')
  const edit = (next: Partial<AuditRetention>) => {
    setPolicy((p) => ({ ...p, ...next }))
    setPreview(null)
    setResult('')
  }
  const save = useMutation({ mutationFn: () => api.setAccessRetention(policy), onSuccess: () => setResult('The policy was saved.') })
  const look = useMutation({ mutationFn: () => api.previewAccessRetention(policy), onSuccess: setPreview })
  const apply = useMutation({
    mutationFn: (expected: number) => api.applyAccessRetention(policy, expected),
    onSuccess: (n) => {
      setPreview(null)
      setResult(`${n} session${n === 1 ? ' was' : 's were'} deleted.`)
    },
  })
  const busy = save.isPending || look.isPending || apply.isPending
  const [custom, setCustom] = useState(() => !PERIODS.some((p) => p.id === String(saved.days)))
  const daysValid = Number.isInteger(policy.days) && policy.days >= 0 && policy.days <= MAX_DAYS
  const error = save.error ?? look.error ?? apply.error
  return (
    <>
      <LabeledField label="Keep sessions for" note="Nothing is deleted on its own. Deleting takes a preview and your confirmation.">
        <OptionSelect
          label="Keep sessions for"
          value={custom ? 'custom' : String(policy.days)}
          options={PERIODS}
          onChange={(v) => {
            setCustom(v === 'custom')
            if (v !== 'custom') edit({ days: Number(v) })
          }}
          disabled={busy}
        />
      </LabeledField>
      {custom && (
        <LabeledField label="Days" note={daysValid ? undefined : `Between 1 and ${MAX_DAYS} days, or 0 to keep every session.`}>
          <Input
            type="number"
            min={0}
            max={MAX_DAYS}
            value={String(policy.days)}
            aria-invalid={!daysValid}
            onChange={(e) => edit({ days: e.target.value === '' ? NaN : Number(e.target.value) })}
            disabled={busy}
            className="w-32"
          />
        </LabeledField>
      )}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={policy.keepBookmarked} onChange={(e) => edit({ keepBookmarked: e.target.checked })} disabled={busy} />
        Always keep bookmarked sessions
      </label>
      <p className="text-xs text-muted-foreground">Sessions that are still open are never deleted.</p>
      {preview && (
        <div role="status" aria-label="Deletion preview" className="rounded-md border border-border bg-muted/40 p-3 text-xs">
          {preview.sessions === 0 ? (
            <p>No session is older than {formatDate(preview.cutoff)}. Nothing would be deleted.</p>
          ) : (
            <>
              <p className="font-medium">
                {preview.sessions} session{preview.sessions === 1 ? '' : 's'} started before {formatDate(preview.cutoff)} would be deleted
                {preview.oldest && `, the oldest from ${formatDate(preview.oldest)}`}.
              </p>
              <p className="text-muted-foreground">
                With them go {preview.comments} comment{preview.comments === 1 ? '' : 's'} and {preview.references} reference
                {preview.references === 1 ? '' : 's'}.
              </p>
            </>
          )}
          {preview.keptBookmarked > 0 && (
            <p className="text-muted-foreground">
              {preview.keptBookmarked} bookmarked session{preview.keptBookmarked === 1 ? ' is' : 's are'} kept.
            </p>
          )}
        </div>
      )}
      {result && (
        <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">
          {result}
        </p>
      )}
      {error && <ErrorBox message={String(error)} />}
      <DialogFooter className="gap-2 sm:justify-between">
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => look.mutate()} disabled={busy || !daysValid || policy.days === 0}>
            {look.isPending && <Spinner />}
            Preview deletion
          </Button>
          {preview && preview.sessions > 0 && (
            <Button variant="destructive" onClick={() => setConfirming(true)} disabled={busy}>
              {apply.isPending && <Spinner />}
              Delete {preview.sessions}
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button onClick={() => save.mutate()} disabled={busy || !daysValid}>
            {save.isPending && <Spinner />}
            Save policy
          </Button>
        </div>
      </DialogFooter>
      {confirming && preview && (
        <ConfirmDialog
          title={`Delete ${preview.sessions} session${preview.sessions === 1 ? '' : 's'}?`}
          action="Delete"
          destructive
          onConfirm={() => {
            setConfirming(false)
            apply.mutate(preview.sessions)
          }}
          onClose={() => setConfirming(false)}
        >
          They, their timelines, comments and references are deleted for good. The deletion itself, with your name, stays in the admin trail.
        </ConfirmDialog>
      )}
    </>
  )
}

export function RetentionDialog({ revision, onClose }: { revision: number; onClose: () => void }) {
  const policy = useLoad('policy', revision, loadPolicy)
  const trail = useLoad('trail', revision, loadTrail)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>History settings</DialogTitle>
          <DialogDescription>How long connection history is kept, and every export and deletion of it.</DialogDescription>
        </DialogHeader>
        {policy.error && <ErrorBox message={policy.error} />}
        {policy.data ? <PolicyForm saved={policy.data} onClose={onClose} /> : !policy.error && <Spinner />}
        <section aria-label="Admin trail" className="space-y-2 border-t border-border pt-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Admin trail</h3>
          {trail.data && trail.data.length === 0 && <p className="text-xs text-muted-foreground">No export, policy change or deletion yet.</p>}
          {trail.data && trail.data.length > 0 && (
            <ol className="max-h-48 space-y-1.5 overflow-y-auto text-xs">
              {trail.data.map((e) => (
                <li key={e.id}>
                  <span className="font-medium">{label(ADMIN_ACTION_LABEL, e.action)}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    · {e.actor} · {formatDateTime(e.at)}
                  </span>
                  <div className="break-words text-muted-foreground">{e.detail}</div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </DialogContent>
    </Dialog>
  )
}
