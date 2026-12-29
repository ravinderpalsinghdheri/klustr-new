import { Bookmark, BookmarkCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Copyable } from '@/features/_shared/Copyable'
import { Field, Section } from '@/features/_shared/DetailPrimitives'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import type { AuditDetail } from '@/lib/api.generated'
import { cn } from '@/lib/utils'
import {
  ENV_LABEL,
  EVENT_LABEL,
  EVENT_TEXT,
  formatDateTime,
  formatDuration,
  formatTime,
  INITIATED_LABEL,
  label,
  liveSeconds,
  STATUS_LABEL,
  STATUS_TEXT,
  TYPE_LABEL,
} from './format'
import { SessionNotes } from './SessionNotes'

export const NO_TERMINAL_RECORDING = 'Terminal activity recording is not enabled for this session.'

type Props = {
  detail: AuditDetail | null
  error: string
  loading: boolean
  now: number
  onBookmark: (on: boolean) => void
  onClose: () => void
}

export function SessionDetail({ detail, error, loading, now, onBookmark, onClose }: Props) {
  const s = detail?.session
  return (
    <aside
      id="session-detail-panel"
      aria-label="Session details"
      className="flex min-h-0 w-[26rem] shrink-0 flex-col overflow-hidden border-l border-border bg-background"
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Session</div>
          <h2 className="truncate text-sm font-semibold" title={s?.serverName}>
            {s ? s.serverName : 'Loading…'}
          </h2>
        </div>
        {s && (
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={s.bookmarked ? 'Remove bookmark' : 'Bookmark session'}
            aria-pressed={s.bookmarked}
            title={s.bookmarked ? 'Remove bookmark' : 'Bookmark session'}
            onClick={() => onBookmark(!s.bookmarked)}
          >
            {s.bookmarked ? <BookmarkCheck className="size-3.5 text-primary" /> : <Bookmark className="size-3.5" />}
          </Button>
        )}
        <Button size="icon" variant="ghost" className="size-6" aria-label="Close session details" title="Close" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {error && <ErrorBox message={error} />}
        {!s && loading && (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        )}
        {s && detail && (
          <>
            <Section title="Connection Information">
              <Field label="Session ID" mono>
                <span className="allow-select">
                  <Copyable value={s.id} title="Copy" />
                </span>
              </Field>
              <Field label="Nemesis User">{s.user || 'Unknown'}</Field>
              <Field label="Remote SSH User" mono>
                <span className="allow-select">{s.remoteUser}</span>
              </Field>
              <Field label="Server Name">{s.serverName}</Field>
              <Field label="Environment">
                <span className={cn(s.environment === 'production' && 'font-medium text-destructive')}>{label(ENV_LABEL, s.environment)}</span>
              </Field>
              <Field label="Remote Address" mono>
                <span className="allow-select">
                  <Copyable value={s.host} title="Copy" />
                </span>
              </Field>
              <Field label="SSH Port" mono>
                {s.port}
              </Field>
              <Field label="Local Source IP" mono={!!s.sourceIp}>
                {s.sourceIp ? <Copyable value={s.sourceIp} title="Copy" /> : 'Not recorded'}
              </Field>
              <Field label="Session Type">{label(TYPE_LABEL, s.type)}</Field>
              <Field label="Started By">{label(INITIATED_LABEL, s.initiatedBy)}</Field>
              <Field label="Connection Start">{formatDateTime(s.startedAt)}</Field>
              <Field label="Signed In">{s.connectedAt ? formatDateTime(s.connectedAt) : 'Never'}</Field>
              <Field label="Connection End">
                {s.endedAt ? formatDateTime(s.endedAt) : s.status === 'interrupted' ? 'Not recorded' : 'Still open'}
              </Field>
              <Field label="Duration">{s.status === 'failed' && !s.connectedAt ? '—' : formatDuration(liveSeconds(s, now))}</Field>
              <Field label="Connection Status">
                <span className={STATUS_TEXT[s.status]}>{label(STATUS_LABEL, s.status)}</span>
              </Field>
              {s.reconnects > 0 && <Field label="Reconnections">{s.reconnects}</Field>}
              {s.endReason && <Field label="End Reason">{s.endReason}</Field>}
            </Section>

            <SessionNotes sessionId={s.id} comments={detail.comments} references={detail.references} />

            <Section title="Session Timeline">
              {detail.events.length === 0 ? (
                <p className="text-xs text-muted-foreground">No events were recorded.</p>
              ) : (
                <ol aria-label="Session timeline" className="space-y-2">
                  {detail.events.map((e) => (
                    <li key={e.id} className="flex gap-3 text-xs">
                      <time dateTime={e.at} title={formatDateTime(e.at)} className="w-[5.75rem] shrink-0 whitespace-nowrap font-mono tabular-nums text-muted-foreground">
                        {formatTime(e.at)}
                      </time>
                      <div className="min-w-0 flex-1">
                        <div className={cn('font-medium', EVENT_TEXT[e.type])}>{label(EVENT_LABEL, e.type)}</div>
                        {e.detail && <div className="break-words text-muted-foreground">{e.detail}</div>}
                        <div className="text-[10px] text-muted-foreground/80">
                          {e.source === 'user' ? 'By the user' : 'Recorded by Nemesis'}
                          {e.actor && ` · ${e.actor}`}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </Section>

            <Section title="Terminal Activity">
              <p className="text-xs text-muted-foreground">{NO_TERMINAL_RECORDING}</p>
              {(s.type === 'terminal' || s.type === 'dedicated-shell') && (
                <p className="text-xs text-muted-foreground">
                  Only when the shell opened and closed is recorded. Commands and output are not.
                </p>
              )}
            </Section>
          </>
        )}
      </div>
    </aside>
  )
}
