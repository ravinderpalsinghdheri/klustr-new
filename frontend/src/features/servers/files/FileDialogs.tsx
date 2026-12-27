import { useEffect, useEffectEvent, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api, type ServersHiddenItems, type ServersTransferRequest } from '@/lib/api'
import type { FileEntry } from '@/store/serverFiles'
import { LabeledField } from '../parts'
import { isFolder, isSystemPath, nameProblem, plural, type Place } from './fileInfo'

function FormDialog({
  title, description, action, destructive, disabled, onSubmit, onClose, children,
}: {
  title: string
  description: ReactNode
  action: string
  destructive?: boolean
  disabled?: boolean
  onSubmit: () => Promise<unknown>
  onClose: () => void
  children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || disabled) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit()
      onClose()
    } catch (err) {
      setError(String(err))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="break-words">{description}</DialogDescription>
          </DialogHeader>
          {children}
          {error && (
            <p role="alert" className="text-xs break-words text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={busy || disabled}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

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
      disabled={system && typed !== server.name}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <NameList names={entries.map((e) => (isFolder(e) ? `${e.name}/` : e.name))} />
      {system && (
        <LabeledField label={`This is a system folder. Type ${server.name} to confirm.`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </LabeledField>
      )}
    </FormDialog>
  )
}

const WHO = ['Owner', 'Group', 'Others']
const WHAT = ['Read', 'Write', 'Execute']

export function PermissionsDialog({
  entries, onSubmit, onClose,
}: {
  entries: FileEntry[]
  onSubmit: (perm: number) => Promise<unknown>
  onClose: () => void
}) {
  const octal = (perm: number) => perm.toString(8).padStart(3, '0')
  const [text, setText] = useState(octal(entries[0].perm))
  const valid = /^[0-7]{3,4}$/.test(text)
  const perm = valid ? parseInt(text, 8) : 0
  return (
    <FormDialog
      title="Edit permissions"
      description={entries.length === 1 ? entries[0].name : `${plural(entries.length)}, starting from ${entries[0].name}`}
      action="Apply"
      disabled={!valid}
      onSubmit={() => onSubmit(perm)}
      onClose={onClose}
    >
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th />
            {WHAT.map((what) => <th key={what} className="py-1 font-medium">{what}</th>)}
          </tr>
        </thead>
        <tbody>
          {WHO.map((who, i) => (
            <tr key={who} className="border-t border-border">
              <th className="py-1.5 text-left font-medium">{who}</th>
              {WHAT.map((what, j) => {
                const bit = 1 << (8 - i * 3 - j)
                return (
                  <td key={what} className="text-center">
                    <Checkbox
                      aria-label={`${who} ${what.toLowerCase()}`}
                      checked={(perm & bit) !== 0}
                      disabled={!valid}
                      onChange={() => setText(octal(perm ^ bit))}
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <LabeledField label="As a number" note="Only the selected items change, not what is inside a folder.">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value.replace(/[^0-7]/g, '').slice(0, 4))}
          inputMode="numeric"
          className="w-24 font-mono text-xs md:text-xs"
        />
      </LabeledField>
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
  request, names, where, onAnswer, onClose,
}: {
  request: ServersTransferRequest
  names: string[]
  where: string
  onAnswer: (onConflict: 'replace' | 'skip') => void
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{names.length === 1 ? `${names[0]} already exists` : `${plural(names.length)} already exist`}</DialogTitle>
          <DialogDescription className="break-words">
            In <span className="font-mono text-xs">{request.toDir}</span> on {where}. Replace overwrites files with the same
            name. Folders are merged: files that are only there stay.
          </DialogDescription>
        </DialogHeader>
        <NameList names={names} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="outline" onClick={() => onAnswer('skip')}>Skip existing</Button>
          <Button variant="destructive" onClick={() => onAnswer('replace')}>Replace</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
