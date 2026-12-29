import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import type { AuditComment } from '@/lib/api.generated'
import { OptionSelect } from '../OptionSelect'
import { LabeledField } from '../parts'
import { CATEGORY_LABEL, MAX_COMMENT, MAX_DESCRIPTION, REF_ID_PATTERN, REF_TYPE_LABEL } from './format'

const categoryOptions = [{ id: '', label: 'No category' }, ...Object.entries(CATEGORY_LABEL).map(([id, label]) => ({ id, label }))]
const refTypeOptions = Object.entries(REF_TYPE_LABEL).map(([id, label]) => ({ id, label }))

type RefDraft = { type: string; id: string; description: string }

function refProblem(ref: RefDraft): string {
  if (!ref.id.trim()) return ''
  if (!REF_ID_PATTERN.test(ref.id.trim())) return 'Use letters, digits and . _ : / # -, such as DEP-1024.'
  if (ref.description.length > MAX_DESCRIPTION) return `At most ${MAX_DESCRIPTION} characters.`
  return ''
}

function ReferenceFields({ value, onChange, disabled }: { value: RefDraft; onChange: (v: RefDraft) => void; disabled: boolean }) {
  const problem = refProblem(value)
  return (
    <div className="grid grid-cols-[auto_1fr] gap-3">
      <LabeledField label="Reference type">
        <OptionSelect label="Reference type" value={value.type} options={refTypeOptions} onChange={(type) => onChange({ ...value, type })} disabled={disabled} />
      </LabeledField>
      <LabeledField label="Reference ID" note={problem || undefined}>
        <Input
          autoComplete="off"
          spellCheck={false}
          value={value.id}
          onChange={(e) => onChange({ ...value, id: e.target.value })}
          placeholder="DEP-1024"
          aria-invalid={!!problem}
          disabled={disabled}
          className="font-mono"
        />
      </LabeledField>
      <div className="col-span-2">
        <LabeledField label="Short description (optional)">
          <Input
            autoComplete="off"
            value={value.description}
            maxLength={MAX_DESCRIPTION}
            onChange={(e) => onChange({ ...value, description: e.target.value })}
            placeholder="Release 2.4 of the web app"
            disabled={disabled}
          />
        </LabeledField>
      </div>
    </div>
  )
}

// Adds a comment, with a reference if one is given, or edits one.
export function CommentDialog({ sessionId, comment, onClose }: { sessionId: string; comment: AuditComment | null; onClose: () => void }) {
  const [category, setCategory] = useState(comment?.category ?? '')
  const [text, setText] = useState(comment?.text ?? '')
  const [ref, setRef] = useState<RefDraft>({ type: 'deployment', id: '', description: '' })
  const save = useMutation({
    mutationFn: async () => {
      if (comment) return api.editAccessComment(comment.id, category, text)
      await api.addAccessComment(sessionId, category, text)
      if (ref.id.trim()) await api.addAccessReference(sessionId, ref.type, ref.id.trim(), ref.description)
    },
    onSuccess: onClose,
  })
  const length = [...text.trim()].length
  const invalid = length === 0 || length > MAX_COMMENT || (!comment && !!refProblem(ref))
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{comment ? 'Edit comment' : 'Add comment'}</DialogTitle>
          <DialogDescription>
            {comment
              ? 'The earlier version stays in the comment’s history.'
              : 'Say why the server was accessed. Your name and the time are saved with it.'}
          </DialogDescription>
        </DialogHeader>
        <LabeledField label="Comment category">
          <OptionSelect label="Comment category" value={category} options={categoryOptions} onChange={setCategory} disabled={save.isPending} />
        </LabeledField>
        <LabeledField label="Comment" note={`${length} of ${MAX_COMMENT} characters`}>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Production deployment completed."
            rows={4}
            disabled={save.isPending}
            autoFocus
          />
        </LabeledField>
        {!comment && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-muted-foreground">Deployment / incident reference (optional)</legend>
            <ReferenceFields value={ref} onChange={setRef} disabled={save.isPending} />
          </fieldset>
        )}
        {save.error && <ErrorBox message={String(save.error)} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={invalid || save.isPending}>
            {save.isPending && <Spinner />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ReferenceDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [ref, setRef] = useState<RefDraft>({ type: 'deployment', id: '', description: '' })
  const save = useMutation({
    mutationFn: () => api.addAccessReference(sessionId, ref.type, ref.id.trim(), ref.description),
    onSuccess: onClose,
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add reference</DialogTitle>
          <DialogDescription>Tie this session to the deployment, incident, change or task it was for.</DialogDescription>
        </DialogHeader>
        <ReferenceFields value={ref} onChange={setRef} disabled={save.isPending} />
        {save.error && <ErrorBox message={String(save.error)} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={!ref.id.trim() || !!refProblem(ref) || save.isPending}>
            {save.isPending && <Spinner />}
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
