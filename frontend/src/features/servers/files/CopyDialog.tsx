import { useEffect, useState, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { api, type ServersHiddenItems, type ServersTransferRequest } from '@/lib/api'
import { otherSide, useServerFiles, type FileEntry, type Side } from '@/store/serverFiles'
import { useServersStore } from '@/store/servers'
import { formatBytes } from '../health'
import { LabeledField } from '../parts'
import { FolderField, type Listed } from './ArchiveDialogs'
import { isFolder, nameProblem, placeOf, plural } from './fileInfo'
import { FormDialog } from './FormDialog'

// Shows what goes where before anything is copied to the other panel's side.
export function CopyDialog({ side, entries, onStart, onClose }: {
  side: Side
  entries: FileEntry[]
  onStart: (request: ServersTransferRequest) => Promise<void>
  onClose: () => void
}) {
  // Both folders as they were when it was opened, wherever the panels go meanwhile.
  const [{ source, target }] = useState(() => {
    const { panes } = useServerFiles.getState()
    return { source: panes[side], target: panes[otherSide(side)] }
  })
  const servers = useServersStore((s) => s.servers)
  const [to, setTo] = useState<Listed>({ path: target.path, entries: target.entries })
  const [typing, setTyping] = useState(false)
  const one = entries.length === 1 ? entries[0] : null
  const [name, setName] = useState(one?.name ?? '')
  const [found, setFound] = useState<ServersHiddenItems | null>(null)
  const [free, setFree] = useState<{ path: string; bytes: number } | null>(null)
  const fromId = source.serverId ?? ''
  const toId = target.serverId ?? ''
  const folders = entries.some(isFolder)

  useEffect(() => {
    if (!folders) return
    let left = false
    api.countHiddenServerFiles(fromId, source.path, entries.map((e) => e.name)).then(
      (items) => !left && setFound(items),
      () => !left && setFound({ count: 0, items: 0, bytes: 0, complete: false }),
    )
    return () => {
      left = true
    }
  }, [folders, fromId, source.path, entries])
  useEffect(() => {
    let left = false
    api.freeServerSpace(toId, to.path).then(
      (bytes) => !left && setFree({ path: to.path, bytes }),
      () => {},
    )
    return () => {
      left = true
    }
  }, [toId, to.path])

  const bytes = folders ? (found?.bytes ?? 0) : entries.reduce((sum, e) => sum + e.size, 0)
  const size = !folders
    ? formatBytes(bytes)
    : !found
      ? 'Counting…'
      : found.items === 0
        ? 'Not known'
        : `${found.complete ? '' : 'At least '}${formatBytes(bytes)}, ${plural(found.items)}${found.count > 0 ? ` (${found.count} hidden)` : ''}`
  const room = free && free.path === to.path && free.bytes >= 0 ? free.bytes : null
  const problem = one ? nameProblem(name, []) : null
  const names = new Set(to.entries.map((e) => e.name))
  const taken = one ? (names.has(name) ? 1 : 0) : entries.filter((e) => names.has(e.name)).length
  const where = placeOf(servers, toId)?.name ?? ''
  return (
    <FormDialog
      wide
      title={one ? `Copy ${one.name}` : `Copy ${plural(entries.length)}`}
      description={`From ${placeOf(servers, fromId)?.name ?? ''} to ${where}. The original stays.`}
      action="Copy"
      disabled={typing || problem !== null}
      onSubmit={() =>
        onStart({
          fromId, fromDir: source.path, names: entries.map((e) => e.name), toId, toDir: to.path, onConflict: '',
          ...(one && name !== one.name && { as: { [one.name]: name } }),
        })
      }
      onClose={onClose}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
        <Fact label={one ? 'Source' : 'Items'}>
          {one ? one.name : (
            <ul aria-label="Selected items" className="max-h-24 overflow-y-auto">
              {entries.slice(0, 100).map((e) => <li key={e.name} className="truncate" title={e.name}>{isFolder(e) ? `${e.name}/` : e.name}</li>)}
              {entries.length > 100 && <li>and {entries.length - 100} more</li>}
            </ul>
          )}
        </Fact>
        <Fact label="Source path">{source.path}</Fact>
        <Fact label="Total size">{size}</Fact>
        <Fact label="Target">{where}</Fact>
        <Fact label="Free space">{room === null ? 'Not known' : formatBytes(room)}</Fact>
      </dl>
      <FolderField serverId={toId} base={target.path} home={target.home} value={to} onChange={setTo} onTyping={setTyping} />
      {one && (
        <LabeledField label="Destination name" note={problem && <span className="text-destructive">{problem}</span>}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono text-xs md:text-xs" />
        </LabeledField>
      )}
      {taken > 0 && (
        <p className="text-xs text-muted-foreground">
          {one ? `${name} already exists there.` : `${plural(taken)} already exist${taken === 1 ? 's' : ''} there.`} You are asked what to do before anything is copied.
        </p>
      )}
      {room !== null && bytes > room && <p className="text-xs text-destructive">There is not enough free space there.</p>}
    </FormDialog>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}
