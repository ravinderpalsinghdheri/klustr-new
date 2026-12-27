import { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api, type ServersHiddenItems, type ServersTransferRequest } from '@/lib/api'
import type { FileEntry } from '@/store/serverFiles'
import { LabeledField } from '../parts'
import { FormDialog } from './FormDialog'
import { TypeName } from './Protection'
import { useProtection } from './useProtection'
import { isFolder, isSystemPath, nameProblem, plural, type Place } from './fileInfo'

export function NameDialog({
  title, action, dir, initial = '', taken, onSubmit, onClose,
}: {
  title: string
  action: string
  dir: string
  initial?: string
  taken: string[]
  onSubmit: (name: string) => Promise<unknown>
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  const problem = name === initial ? null : nameProblem(name, taken)
  return (
    <FormDialog
      title={title}
      description={<>In <span className="font-mono text-xs">{dir}</span></>}
      action={action}
      disabled={name === initial || problem !== null}
      onSubmit={() => onSubmit(name)}
      onClose={onClose}
    >
      <LabeledField label="Name" note={problem && <span className="text-destructive">{problem}</span>}>
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          // The part before the extension is what usually changes.
          onFocus={(e) => e.target.setSelectionRange(0, initial.lastIndexOf('.') > 0 ? initial.lastIndexOf('.') : initial.length)}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs md:text-xs"
        />
      </LabeledField>
    </FormDialog>
  )
}

function NameList({ names }: { names: string[] }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-md border border-border px-3 py-2 font-mono text-xs">
      {names.slice(0, 100).map((name) => (
        <li key={name} className="truncate" title={name}>{name}</li>
      ))}
      {names.length > 100 && <li>and {names.length - 100} more</li>}
    </ul>
  )
}

export function DeleteDialog({
  server, dir, entries, onSubmit, onClose,
}: {
  server: Place
  dir: string
  entries: FileEntry[]
  onSubmit: () => Promise<unknown>
  onClose: () => void
}) {
  const [typed, setTyped] = useState('')
  const system = isSystemPath(dir)
  const guard = useProtection(server.id)
  return (
    <FormDialog
      title={`Delete ${entries.length === 1 ? entries[0].name : plural(entries.length)}?`}
      description={
        <>
          From <span className="font-mono text-xs">{dir}</span> on {server.id ? server.name : 'this computer'}.{' '}
          {entries.some((e) => e.type === 'dir') && 'Folders are deleted with everything in them. '}
          This cannot be undone.
        </>
      }
      action="Delete"
      destructive
      disabled={system ? typed !== server.name : !guard.passed}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <NameList names={entries.map((e) => (isFolder(e) ? `${e.name}/` : e.name))} />
      {system && (
        <LabeledField label={`This is a system folder. Type ${server.name} to confirm.`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </LabeledField>
      )}
      {!system && guard.field}
    </FormDialog>
  )
}

// Looks for hidden files in the folders of a transfer and starts it at once
// when there are none.
export function HiddenItemsDialog({ request, onStart, onClose }: { request: ServersTransferRequest; onStart: () => void; onClose: () => void }) {
  const [found, setFound] = useState<ServersHiddenItems | null>(null)
  const [slow, setSlow] = useState(false)
  const arrived = useEffectEvent((items: ServersHiddenItems) => (items.count === 0 && items.complete ? onStart() : setFound(items)))
  const failed = useEffectEvent((e: unknown) => {
    toast.error('The transfer did not start', { description: String(e) })
    onClose()
  })
  useEffect(() => {
    let left = false
    const timer = setTimeout(() => setSlow(true), 400)
    api.countHiddenServerFiles(request.fromId, request.fromDir, request.names).then(
      (items) => !left && arrived(items),
      (e) => !left && failed(e),
    )
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [request])
  if (!found && !slow) return null
  const what = request.names.length === 1 ? request.names[0] : `The ${request.names.length} selected items`
  const action = request.toId ? 'Upload' : 'Download'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {!found ? 'Looking for hidden files…' : `${action} with ${found.complete ? '' : found.count ? 'at least ' : 'possibly '}${found.count ? plural(found.count, 'hidden item') : 'hidden items'}?`}
          </DialogTitle>
          <DialogDescription className="break-words">
            {!found
              ? `In ${what}.`
              : found.count > 0
                ? `${what} ${request.names.length === 1 ? 'contains' : 'contain'} ${found.complete ? '' : 'at least '}${plural(found.count, 'hidden item')}, counting everything in hidden folders. ${found.count === 1 ? 'It is' : 'They are'} copied too.`
                : 'Hidden files are copied too.'}
            {found && !found.complete && ' Not every folder could be checked.'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {found && <Button autoFocus onClick={onStart}>{action}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ConflictDialog({
  request, names, where, protectedAs = null, canRename, onAnswer, onClose,
}: {
  request: ServersTransferRequest
  names: string[]
  where: string
  // The name to type before anything is replaced on a protected server.
  protectedAs?: string | null
  canRename: boolean
  onAnswer: (onConflict: 'replace' | 'skip' | 'rename') => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState('')
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={canRename ? 'sm:max-w-md' : undefined}>
        <DialogHeader>
          <DialogTitle>{names.length === 1 ? `${names[0]} already exists` : `${plural(names.length)} already exist`}</DialogTitle>
          <DialogDescription className="break-words">
            In <span className="font-mono text-xs">{request.toDir}</span> on {where}. Replace overwrites files with the same
            name. Folders are merged: files that are only there stay.
            {canRename && ' Rename keeps both and gives the copy a free name, such as notes-2.txt.'}
          </DialogDescription>
        </DialogHeader>
        <NameList names={names} />
        {protectedAs !== null && <TypeName name={protectedAs} action="replace" value={typed} onChange={setTyped} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {canRename && <Button variant="outline" onClick={() => onAnswer('rename')}>Rename</Button>}
          <Button variant="outline" onClick={() => onAnswer('skip')}>Skip existing</Button>
          <Button variant="destructive" disabled={protectedAs !== null && typed !== protectedAs} onClick={() => onAnswer('replace')}>Replace</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
