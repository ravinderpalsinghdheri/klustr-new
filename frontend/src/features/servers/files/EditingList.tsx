import { useEffect, useState } from 'react'
import { AppWindow, ChevronDown, ChevronUp, ExternalLink, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { formatTimestamp } from '@/lib/time'
import { cn } from '@/lib/utils'
import { typeOf } from '@/store/openWith'
import { isPending, useServerEdits, type Edit } from '@/store/serverEdits'
import { HEALTH_TEXT, type HealthKind } from '../health'
import { DiscardEditDialog, LEFT_TOAST } from './EditDialogs'
import { baseName, plural } from './fileInfo'
import { ChooseAppDialog } from './OpenWithDialogs'

const STATES: Record<string, { text: string; kind: HealthKind }> = {
  synced: { text: 'Synced', kind: 'online' },
  changed: { text: 'Local Changes', kind: 'warning' },
  uploading: { text: 'Uploading', kind: 'checking' },
  failed: { text: 'Upload Failed', kind: 'offline' },
  conflict: { text: 'Conflict Detected', kind: 'offline' },
  disconnected: { text: 'Disconnected', kind: 'warning' },
}

const fails = (what: string) => (e: unknown) => void toast.error(what, { description: String(e) })

// The files of servers that are open in other applications.
export function EditingList() {
  const edits = useServerEdits((s) => s.edits)
  const [open, setOpen] = useState(true)
  const listed = edits.length > 0
  useEffect(() => {
    if (listed) toast.dismiss(LEFT_TOAST)
  }, [listed])
  if (!listed) return null
  const pending = edits.filter(isPending).length
  return (
    <section aria-label="Editing" className="shrink-0 border-t border-border">
      <div className="flex h-9 items-center gap-2 px-4 text-xs">
        <button type="button" className="flex items-center gap-1 font-medium" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          Editing
        </button>
        <span className="text-muted-foreground">{pending > 0 ? `${plural(pending, 'file')} not uploaded` : 'Everything is uploaded'}</span>
      </div>
      {open && (
        <ul className="max-h-44 overflow-y-auto border-t border-border">
          {edits.map((e) => <EditRow key={e.id} edit={e} />)}
        </ul>
      )}
    </section>
  )
}

function EditRow({ edit: e }: { edit: Edit }) {
  const [choosing, setChoosing] = useState(false)
  const [closing, setClosing] = useState(false)
  const { apply, resolve } = useServerEdits.getState()
  const { text, kind } = STATES[e.state] ?? STATES.changed
  const name = baseName(e.file)
  const reopen = (app: { id: string; name: string }) => api.openServerFileWith(e.linkId, e.file, app.id, app.name, true).then(apply)
  const note = e.problem || (e.left ? 'From the last time. Upload it when you are ready.' : e.state === 'disconnected' ? 'Uploaded when the server is connected again.' : '')
  return (
    <li className="flex items-center gap-3 px-4 py-1.5 text-xs">
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium" title={e.file}>{name}</span>
          <span className="shrink-0 text-muted-foreground">on {e.server} in {e.appName}</span>
        </p>
        <p className={cn('truncate', e.problem ? 'text-destructive' : 'text-muted-foreground')} title={note || `Copy: ${e.local}`}>
          {note || <span className="font-mono text-[11px]">{e.file}</span>}
        </p>
      </div>
      <div className="shrink-0 text-right text-muted-foreground tabular-nums">
        {e.lastSaved && <p>Saved {formatTimestamp(e.lastSaved)}</p>}
        <p>Synced {formatTimestamp(e.lastSynced)}</p>
      </div>
      <span role="status" className={cn('w-28 shrink-0 text-right', HEALTH_TEXT[kind])}>{text}</span>
      <div className="flex shrink-0 items-center gap-1">
        {e.state === 'conflict' ? (
          <Button size="xs" variant="outline" onClick={() => resolve(e.id)}>Resolve…</Button>
        ) : (
          isPending(e) && (
            <Button
              size="xs"
              variant="outline"
              disabled={e.state === 'uploading'}
              onClick={() => void api.uploadServerEdit(e.id).catch(fails('Not uploaded'))}
            >
              <Upload />
              {e.state === 'failed' ? 'Retry' : 'Upload now'}
            </Button>
          )
        )}
        <Button size="icon-xs" variant="ghost" aria-label={`Open ${name} in ${e.appName} again`} title={`Open in ${e.appName} again`} onClick={() => void reopen({ id: e.appId, name: e.appName }).catch(fails(`${name} did not open`))}>
          <ExternalLink />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={`Open ${name} with another application`} title="Reopen with…" onClick={() => setChoosing(true)}>
          <AppWindow />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Stop editing ${name}`}
          title="Stop editing. What you save in the application later is not uploaded."
          onClick={() => (isPending(e) ? setClosing(true) : void api.closeServerEdit(e.id).catch(fails('The copy was not deleted')))}
        >
          <X />
        </Button>
      </div>
      {choosing && <ChooseAppDialog type={typeOf(name)} external onOpen={reopen} onClose={() => setChoosing(false)} />}
      {closing && <DiscardEditDialog edit={e} onClose={() => setClosing(false)} />}
    </li>
  )
}
