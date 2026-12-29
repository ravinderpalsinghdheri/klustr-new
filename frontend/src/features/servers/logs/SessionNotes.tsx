import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Link2, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/features/_shared/DetailPrimitives'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import type { AuditComment, AuditReference } from '@/lib/api.generated'
import { ConfirmDialog } from '../parts'
import { CommentDialog, ReferenceDialog } from './AnnotationDialogs'
import { CATEGORY_LABEL, formatDateTime, label, REF_TYPE_LABEL } from './format'

const ACTION_LABEL: Record<string, string> = { created: 'Written', edited: 'Edited', deleted: 'Deleted' }

function History({ comment }: { comment: AuditComment }) {
  const [open, setOpen] = useState(false)
  if (comment.revisions.length < 2) return null
  return (
    <div className="mt-1">
      <button
        type="button"
        className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        Edit history ({comment.revisions.length})
      </button>
      {open && (
        <ol aria-label="Edit history" className="mt-1 space-y-1 border-l border-border pl-2">
          {comment.revisions.map((v, i) => (
            <li key={i} className="text-[11px]">
              <div className="text-muted-foreground">
                {label(ACTION_LABEL, v.action)} by {v.actor} · {formatDateTime(v.at)}
                {v.category && ` · ${label(CATEGORY_LABEL, v.category)}`}
              </div>
              {v.text && <div className="whitespace-pre-wrap break-words">{v.text}</div>}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function SessionNotes({ sessionId, comments, references }: { sessionId: string; comments: AuditComment[]; references: AuditReference[] }) {
  const [editing, setEditing] = useState<AuditComment | 'new' | null>(null)
  const [addingRef, setAddingRef] = useState(false)
  const [deleting, setDeleting] = useState<AuditComment | null>(null)
  const change = useMutation({
    mutationFn: (op: () => Promise<unknown>) => op(),
  })
  const activeRefs = references.filter((r) => !r.removedAt)
  const removedRefs = references.filter((r) => r.removedAt)
  return (
    <>
      <Section title="References">
        {activeRefs.length === 0 && <p className="text-xs text-muted-foreground">No deployment or incident reference.</p>}
        {activeRefs.length > 0 && (
          <ul aria-label="References" className="space-y-1.5">
            {activeRefs.map((r) => (
              <li key={r.id} className="flex items-start gap-2 text-xs">
                <span className="shrink-0 rounded border border-border px-1.5 py-px text-[10px]">
                  {label(REF_TYPE_LABEL, r.type)}
                </span>
                <div className="min-w-0 flex-1">
                  <span className="allow-select font-mono font-medium">{r.refId}</span>
                  {r.description && <span className="text-muted-foreground"> · {r.description}</span>}
                  <div className="text-[10px] text-muted-foreground/80">
                    Added by {r.addedBy} · {formatDateTime(r.createdAt)}
                  </div>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-5 shrink-0"
                  aria-label={`Remove reference ${r.refId}`}
                  title="Remove reference"
                  disabled={change.isPending}
                  onClick={() => change.mutate(() => api.removeAccessReference(r.id))}
                >
                  <X className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {removedRefs.length > 0 && (
          <p className="text-[10px] text-muted-foreground/80">
            Removed: {removedRefs.map((r) => `${r.refId} (by ${r.removedBy})`).join(', ')}
          </p>
        )}
        <Button size="sm" variant="outline" className="mt-2 h-7" onClick={() => setAddingRef(true)}>
          <Link2 className="size-3.5" />
          Add reference
        </Button>
      </Section>

      <Section title="Comments">
        {comments.length === 0 && <p className="text-xs text-muted-foreground">No comments yet. Say why the server was accessed.</p>}
        {comments.length > 0 && (
          <ul aria-label="Comments" className="space-y-3">
            {comments.map((c) => (
              <li key={c.id} className="text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium">{c.author}</span>
                  <span className="text-[10px] text-muted-foreground">{formatDateTime(c.createdAt)}</span>
                  {c.editedAt && !c.deletedAt && <span className="text-[10px] text-muted-foreground">(edited)</span>}
                  <span className="flex-1" />
                  {c.mine && (
                    <>
                      <Button size="icon" variant="ghost" className="size-5" aria-label="Edit comment" title="Edit" onClick={() => setEditing(c)}>
                        <Pencil className="size-3" />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-5" aria-label="Delete comment" title="Delete" onClick={() => setDeleting(c)}>
                        <Trash2 className="size-3" />
                      </Button>
                    </>
                  )}
                </div>
                {c.deletedAt ? (
                  <p className="italic text-muted-foreground">
                    Deleted by {c.deletedBy} · {formatDateTime(c.deletedAt)}
                  </p>
                ) : (
                  <>
                    {c.category && (
                      <span className="mt-0.5 inline-block rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                        {label(CATEGORY_LABEL, c.category)}
                      </span>
                    )}
                    <p className="allow-select mt-0.5 whitespace-pre-wrap break-words">{c.text}</p>
                  </>
                )}
                <History comment={c} />
              </li>
            ))}
          </ul>
        )}
        <Button size="sm" variant="outline" className="mt-2 h-7" onClick={() => setEditing('new')}>
          <MessageSquarePlus className="size-3.5" />
          Add comment
        </Button>
      </Section>

      {change.error && <ErrorBox message={String(change.error)} />}
      {editing && <CommentDialog sessionId={sessionId} comment={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {addingRef && <ReferenceDialog sessionId={sessionId} onClose={() => setAddingRef(false)} />}
      {deleting && (
        <ConfirmDialog
          title="Delete comment?"
          action="Delete"
          destructive
          onConfirm={() => {
            const id = deleting.id
            setDeleting(null)
            change.mutate(() => api.deleteAccessComment(id))
          }}
          onClose={() => setDeleting(null)}
        >
          The comment is hidden, but the record that you wrote and deleted it stays in the session’s history.
        </ConfirmDialog>
      )}
    </>
  )
}
