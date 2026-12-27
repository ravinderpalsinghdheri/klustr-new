import { lazy, Suspense, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useThemeMode } from '@/features/_shared/useThemeMode'
import { api } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { isPending, useServerEdits, type Edit } from '@/store/serverEdits'
import { SIDES, useServerFiles } from '@/store/serverFiles'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { ConfirmDialog } from '../parts'
import { useProtection } from './useProtection'
import { baseName, parentPath, plural } from './fileInfo'

const DiffEditor = lazy(() => import('@/lib/monaco').then((m) => ({ default: m.DiffEditor })))

// Follows the files open in other applications, whatever is on screen: the user
// comes back from an editor, not from the FTP / SFTP window.
export function EditsHost() {
  const resolving = useServerEdits((s) => s.edits.find((e) => e.id === s.resolving))
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    const { apply, resolve } = useServerEdits.getState()
    const stopEdits = EventsOn('servers:edit', (edit: Edit) => {
      const before = useServerEdits.getState().edits.find((e) => e.id === edit.id)
      apply(edit)
      if (before && before.revision < edit.revision) announce(before, edit)
      if (edit.state === 'conflict' && before?.state !== 'conflict') resolve(edit.id)
    })
    const stopClosing = EventsOn('servers:edits-closing', () => setClosing(true))
    api.listServerEdits().then((edits) => {
      edits.forEach(apply)
      const left = edits.filter((e) => e.left)
      if (left.length > 0) remind(left)
    }).catch(() => {})
    return () => {
      stopEdits()
      stopClosing()
    }
  }, [])

  return (
    <>
      {resolving && !closing && <EditConflictDialog key={resolving.id} edit={resolving} />}
      {closing && <LeaveEditsDialog action="Close" onLeave={() => api.closeMainWindow()} onClose={() => setClosing(false)} />}
    </>
  )
}

function announce(before: Edit, edit: Edit) {
  const name = baseName(edit.file)
  if (edit.state === 'failed' && before.state !== 'failed') toast.error(`${name} was not uploaded to ${edit.server}`, { description: edit.problem })
  if (edit.state === 'disconnected' && before.state !== 'disconnected') {
    toast.warning(`${name} is saved only on this computer`, { description: `It is uploaded when ${edit.server} is connected in FTP / SFTP again.` })
  }
  if (edit.state === 'synced' && edit.lastSynced !== before.lastSynced) {
    const { panes, refresh } = useServerFiles.getState()
    for (const side of SIDES) {
      if (panes[side].serverId === edit.linkId && panes[side].path === parentPath(edit.file)) void refresh(side)
    }
  }
}

// This one stays until the list is on screen, which it would cover.
export const LEFT_TOAST = 'edits-left'

function remind(left: Edit[]) {
  const [first] = left
  toast.warning(`${plural(left.length, 'file')} not uploaded last time`, {
    description: left.map((e) => `${baseName(e.file)} on ${e.server}`).join(', '),
    id: LEFT_TOAST,
    duration: Infinity,
    action: {
      label: 'Show',
      onClick: () => {
        useUIStore.getState().setWorkspace('servers')
        useServersStore.getState().openFiles(first.serverId)
      },
    },
  })
}

async function keep(edit: Edit) {
  try {
    const to = await api.keepServerEdit(edit.id)
    if (to) toast.success('Your version was kept', { description: to })
    return to !== ''
  } catch (e) {
    toast.error('Your version was not saved', { description: String(e) })
    return false
  }
}

export function DiscardEditDialog({ edit, onClose }: { edit: Edit; onClose: () => void }) {
  const name = baseName(edit.file)
  return (
    <ConfirmDialog
      title={`Discard your changes to ${name}?`}
      action="Discard"
      destructive
      onConfirm={() => void api.closeServerEdit(edit.id).catch((e) => toast.error(String(e)))}
      onClose={onClose}
    >
      What you saved is not on {edit.server} yet. The copy on this computer is deleted; the file on the server stays as it is.
    </ConfirmDialog>
  )
}

function EditConflictDialog({ edit }: { edit: Edit }) {
  const [comparing, setComparing] = useState(false)
  const close = () => useServerEdits.getState().resolve(null)
  const name = baseName(edit.file)
  const gone = edit.problem.includes('no longer there')
  const guard = useProtection(edit.linkId)
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className={comparing ? 'sm:max-w-5xl' : 'sm:max-w-2xl'}>
        <DialogHeader>
          <DialogTitle>{gone ? `${name} was deleted on ${edit.server}` : `${name} was changed on ${edit.server}`}</DialogTitle>
          <DialogDescription>
            {gone ? 'It was there when you opened it.' : 'Someone or something changed it since you opened it.'} Your version was not uploaded.
          </DialogDescription>
        </DialogHeader>
        {comparing && <Compare edit={edit} />}
        {guard.field}
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={close}>Cancel</Button>
          {!gone && <Button variant="outline" aria-pressed={comparing} onClick={() => setComparing(!comparing)}>{comparing ? 'Hide Changes' : 'Compare Changes'}</Button>}
          <Button variant="outline" title="Saves your version to a folder you choose, and stops editing" onClick={() => void keep(edit).then((kept) => kept && close())}>
            Keep Local Copy…
          </Button>
          <Button
            variant="destructive"
            disabled={!guard.passed}
            onClick={() => {
              close()
              void api.replaceWithServerEdit(edit.id).catch((e) => toast.error('Not uploaded', { description: String(e) }))
            }}
          >
            {gone ? 'Upload Again' : 'Replace Remote File'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Compare({ edit }: { edit: Edit }) {
  const theme = useThemeMode()
  const [texts, setTexts] = useState<{ theirs: string; mine: string } | string | null>(null)
  useEffect(() => {
    let left = false
    Promise.all([api.readServerTextFile(edit.linkId, edit.file), api.readServerTextFile('', edit.local)])
      .then(([theirs, mine]) => !left && setTexts(theirs.binary || mine.binary ? 'This is not a text file, so it cannot be compared here.' : { theirs: theirs.text, mine: mine.text }))
      .catch((e) => !left && setTexts(String(e)))
    return () => {
      left = true
    }
  }, [edit.linkId, edit.file, edit.local])
  if (texts === null || typeof texts === 'string') return <p className="text-xs text-muted-foreground">{texts ?? 'Loading…'}</p>
  return (
    <div className="min-w-0">
      <div className="grid grid-cols-2 pb-1 text-xs text-muted-foreground">
        <span>On {edit.server}</span>
        <span>Yours</span>
      </div>
      <div className="h-[50vh] overflow-hidden rounded-md border border-border">
        <Suspense fallback={null}>
          <DiffEditor
            original={texts.theirs}
            modified={texts.mine}
            language={/\.ya?ml$/i.test(edit.file) ? 'yaml' : 'plaintext'}
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false, automaticLayout: true }}
          />
        </Suspense>
      </div>
    </div>
  )
}

// Asks before leaving while something saved in another application is not on its server.
export function LeaveEditsDialog({ action, linkId, onLeave, onClose }: {
  action: 'Close' | 'Disconnect'
  // Only the files of this connection; all without it.
  linkId?: string
  onLeave: () => Promise<unknown>
  onClose: () => void
}) {
  const edits = useServerEdits((s) => s.edits)
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const pending = edits.filter((e) => isPending(e) && (!linkId || e.linkId === linkId))
  const run = async (first: () => Promise<boolean>) => {
    setBusy(true)
    try {
      if (await first()) {
        await onLeave()
        onClose()
      }
    } catch (e) {
      toast.error(String(e))
    }
    setBusy(false)
  }
  const upload = () => run(async () => {
    const left = await api.flushServerEdits(pending.map((e) => e.id))
    left.forEach(useServerEdits.getState().apply)
    setTried(true)
    return left.length === 0
  })
  const discard = () => run(async () => {
    await Promise.all(pending.map((e) => api.closeServerEdit(e.id)))
    return true
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tried && pending.length > 0 ? 'Some files were not uploaded' : `${plural(pending.length, 'file')} not uploaded yet`}</DialogTitle>
          <DialogDescription>
            {tried && pending.length > 0
              ? `${action} anyway keeps your versions on this computer and lists them the next time.`
              : 'You saved them in another application, but they are not on the server. Text you have not saved there yet is not known here.'}
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
          {pending.map((e) => (
            <li key={e.id} className="px-3 py-1.5">
              <p className="truncate" title={e.file}><span className="font-medium">{baseName(e.file)}</span> <span className="text-muted-foreground">on {e.server}</span></p>
              {(e.problem || e.state === 'disconnected') && <p className={cn('truncate', 'text-destructive')}>{e.problem || 'The server is not connected'}</p>}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={busy} title="Deletes your versions from this computer" onClick={() => void discard()}>Discard</Button>
          {tried ? (
            <Button disabled={busy} onClick={() => void run(async () => true)}>{action} Anyway</Button>
          ) : (
            <Button disabled={busy} onClick={() => void upload()}>{busy ? 'Uploading…' : `Upload and ${action}`}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
