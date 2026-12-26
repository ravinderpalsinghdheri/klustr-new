import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import { useUIStore } from '@/store/ui'
import { selectGroup, INSTALL_TITLE, useServersStore, type Runbook } from '@/store/servers'
import { inGroup, isReachable, listCount } from './health'
import { ConfirmDialog, LabeledField, ServerPicker, ViewHeader } from './parts'
import { ServersTable, type Column } from './ServersTable'
import { TaskList } from './TaskList'

const NEW: Runbook = { id: '', name: '', description: '', script: '', elevated: false }

export function RunbooksView() {
  const runbooks = useServersStore((s) => s.runbooks)
  const tasks = useServersStore((s) => s.tasks)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'run' | 'remove'; runbook: Runbook } | null>(null)
  const close = () => setDialog(null)
  const { loadRunbooks } = useServersStore.getState()

  const columns: Column<Runbook>[] = [
    { id: 'name', header: 'Name', sort: (r) => r.name, cell: (r) => <span className="font-medium">{r.name}</span> },
    {
      id: 'description',
      header: 'Description',
      cell: (r) => <span className="text-muted-foreground">{r.description || '–'}</span>,
    },
    { id: 'as', header: 'Runs as', cell: (r) => (r.elevated ? 'Administrator' : 'Your user') },
    {
      id: 'actions',
      header: '',
      cell: (runbook) => (
        <div className="flex justify-end gap-1">
          <Button size="xs" variant="outline" disabled={readOnly} onClick={() => setDialog({ kind: 'run', runbook })}>
            <Play />
            Run
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={`Edit ${runbook.name}`} title="Edit" onClick={() => setDialog({ kind: 'edit', runbook })}>
            <Pencil />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={`Delete ${runbook.name}`} title="Delete" onClick={() => setDialog({ kind: 'remove', runbook })}>
            <Trash2 />
          </Button>
        </div>
      ),
    },
  ]
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewHeader title="Runbooks" count={listCount(runbooks.length, runbooks.length, 'runbook')}>
        <Button size="sm" onClick={() => setDialog({ kind: 'edit', runbook: NEW })}>
          <Plus />
          New runbook
        </Button>
      </ViewHeader>
      <ServersTable
        label="Runbooks"
        columns={columns}
        rows={runbooks}
        rowKey={(r) => r.id}
        empty="A runbook is a saved script you can run on one or more servers."
      />
      <TaskList title="Recent runs" tasks={tasks.filter((t) => t.title !== INSTALL_TITLE)} />
      {dialog?.kind === 'edit' && <RunbookEditor runbook={dialog.runbook} onClose={close} />}
      {dialog?.kind === 'run' && <RunDialog runbook={dialog.runbook} onClose={close} />}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title={`Delete ${dialog.runbook.name}?`}
          action="Delete"
          destructive
          onConfirm={() =>
            api
              .removeRunbook(dialog.runbook.id)
              .then(loadRunbooks)
              .catch((e) => toast.error('Could not delete it', { description: String(e) }))
          }
          onClose={close}
        >
          The saved script is deleted. Servers are not changed.
        </ConfirmDialog>
      )}
    </div>
  )
}

function RunbookEditor({ runbook, onClose }: { runbook: Runbook; onClose: () => void }) {
  const [draft, setDraft] = useState(runbook)
  const patch = (next: Partial<Runbook>) => setDraft((d) => ({ ...d, ...next }))
  const save = useMutation({
    mutationFn: () => api.saveRunbook(draft),
    onSuccess: async () => {
      await useServersStore.getState().loadRunbooks()
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{runbook.id ? 'Edit runbook' : 'New runbook'}</DialogTitle>
          <DialogDescription>Runs with bash on Linux and PowerShell on Windows. Saved as plain text: keep passwords out of it.</DialogDescription>
        </DialogHeader>
        <LabeledField label="Name">
          <Input value={draft.name} onChange={(e) => patch({ name: e.target.value })} autoFocus />
        </LabeledField>
        <LabeledField label="Description">
          <Input value={draft.description} onChange={(e) => patch({ description: e.target.value })} />
        </LabeledField>
        <LabeledField label="Script">
          <Textarea
            value={draft.script}
            onChange={(e) => patch({ script: e.target.value })}
            spellCheck={false}
            placeholder="df -h /"
            className="h-56 resize-y font-mono text-xs md:text-xs"
          />
        </LabeledField>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={draft.elevated} onChange={(e) => patch({ elevated: e.target.checked })} />
          Run as administrator (sudo)
        </label>
        {save.error && <ErrorBox message={String(save.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !draft.name.trim() || !draft.script.trim()}>
            {save.isPending && <Spinner />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RunDialog({ runbook, onClose }: { runbook: Runbook; onClose: () => void }) {
  const servers = useServersStore((s) => s.servers)
  const status = useServersStore((s) => s.status)
  const group = useServersStore(selectGroup)
  const targets = servers.filter((s) => inGroup(s, group) && isReachable(status[s.id]))
  const [picked, setPicked] = useState<string[]>([])
  // A server that went offline while the dialog was open is not a target.
  const chosen = picked.filter((id) => targets.some((s) => s.id === id))
  const run = useMutation({
    mutationFn: () => api.runRunbook(runbook.id, chosen),
    onSuccess: (tasks) => {
      tasks.forEach(useServersStore.getState().applyTask)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && !run.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run {runbook.name}</DialogTitle>
          <DialogDescription>
            Runs {runbook.elevated ? 'as administrator ' : ''}on the servers you pick, at the same time.
          </DialogDescription>
        </DialogHeader>
        <pre className="allow-select max-h-40 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-words">
          {runbook.script}
        </pre>
        {targets.length === 0 ? (
          <p className="text-xs text-muted-foreground">No server is online.</p>
        ) : (
          <ServerPicker servers={targets} selected={chosen} onChange={setPicked} />
        )}
        {run.error && <ErrorBox message={String(run.error)} />}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={run.isPending}>
            Cancel
          </Button>
          <Button onClick={() => run.mutate()} disabled={run.isPending || chosen.length === 0}>
            {run.isPending && <Spinner />}
            {chosen.length > 0 ? `Run on ${chosen.length} server${chosen.length === 1 ? '' : 's'}` : 'Run'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
