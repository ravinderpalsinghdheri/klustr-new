import { useEffect, useRef, useState } from 'react'
import { CornerLeftUp, Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { api, type ServersTransfer } from '@/lib/api'
import { rememberFolders } from '@/store/folderCache'
import type { FileEntry } from '@/store/serverFiles'
import { OptionSelect } from '../OptionSelect'
import { LabeledField } from '../parts'
import { FormDialog } from './FormDialog'
import { archiveFormat, isFolder, isRoot, joinPath, nameProblem, parentPath, plural } from './fileInfo'
import { useProtection } from './useProtection'
import { SmartPathInput } from './SmartPathInput'
import { resolveTyped } from './typedPath'

const FORMATS = [
  { id: '.zip', label: 'ZIP (.zip)' },
  { id: '.tar.gz', label: 'TAR.GZ (.tar.gz)' },
  { id: '.tar', label: 'TAR (.tar)' },
]

export type Listed = { path: string; entries: FileEntry[] }

// Picks a folder on one computer. A path that was typed counts once it
// could be read, so what is chosen always exists.
export function FolderField({ serverId, base, home, value, onChange, onTyping }: {
  serverId: string
  base: string
  home: string
  value: Listed
  onChange: (next: Listed) => void
  // Until the typed path is checked, nothing may start in the one before.
  onTyping: (typing: boolean) => void
}) {
  const [text, setText] = useState(value.path)
  const [open, setOpen] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const latest = useRef(0)
  const type = (next: string) => {
    latest.current++
    setText(next)
    setProblem(null)
    onTyping(next !== value.path)
  }
  const go = async (typed: string) => {
    type(typed)
    if (typed === value.path) return
    if (!typed.trim()) return setProblem('Type a path, such as /home')
    const path = resolveTyped(typed.trim(), base, home)
    const request = ++latest.current
    try {
      const { path: at, entries } = await api.listServerFiles(serverId, path)
      if (request !== latest.current) return
      rememberFolders(serverId, at, entries)
      setText(at)
      onChange({ path: at, entries })
      onTyping(false)
    } catch (e) {
      if (request === latest.current) setProblem(`${path}: ${String(e)}`)
    }
  }
  const row = 'flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted'
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Destination folder</span>
        <span className="flex gap-2">
          <SmartPathInput
            label="Destination folder"
            serverId={serverId}
            base={base}
            home={home}
            value={text}
            onChange={type}
            onGo={(typed) => void go(typed)}
            enterGoes={text !== value.path}
            onBlur={() => void go(text)}
            invalid={problem !== null}
            className="font-mono text-xs md:text-xs"
          />
          <Button type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>Browse</Button>
        </span>
        {problem && <p role="alert" className="text-[11px] break-words text-destructive">{problem}</p>}
      </div>
      {open && (
        <ul aria-label="Folders" className="max-h-36 overflow-y-auto rounded-md border border-border text-xs">
          {!isRoot(value.path) && (
            <li><button type="button" className={row} onClick={() => void go(parentPath(value.path))}><CornerLeftUp className="size-3.5" aria-hidden />..</button></li>
          )}
          {value.entries.filter(isFolder).map((e) => (
            <li key={e.name}>
              <button type="button" className={row} onClick={() => void go(joinPath(value.path, e.name))}>
                <Folder className="size-3.5 shrink-0 text-primary" aria-hidden />
                <span className="truncate whitespace-pre">{e.name}</span>
              </button>
            </li>
          ))}
          {!value.entries.some(isFolder) && <li className="px-3 py-1.5 text-muted-foreground">No folders here</li>}
        </ul>
      )}
    </div>
  )
}

type Props = { serverId: string; where: string; dir: string; home: string; all: FileEntry[]; onStarted: (t: ServersTransfer) => void; onClose: () => void }

export function CompressDialog({ serverId, where, dir, home, all, entries, onStarted, onClose }: Props & { entries: FileEntry[] }) {
  const [to, setTo] = useState<Listed>({ path: dir, entries: all })
  const [typing, setTyping] = useState(false)
  const [name, setName] = useState(() => {
    if (entries.length > 1) return dir.split('/').filter(Boolean).at(-1) ?? 'archive'
    return isFolder(entries[0]) ? entries[0].name : entries[0].name.replace(/(?<=.)\.[^.]+$/, '')
  })
  const [format, setFormat] = useState('.zip')
  const [replace, setReplace] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.select(), [])
  const archive = name.toLowerCase().endsWith(format) ? name : name + format
  const problem = nameProblem(name, [])
  const there = to.entries.find((e) => e.name === archive)
  const blocked = there && there.type !== 'file'
  // Agreeing to replace one file says nothing about the next.
  const agreed = replace === joinPath(to.path, archive)
  const guard = useProtection(serverId)
  return (
    <FormDialog
      wide
      title="Compress"
      description={`${entries.length === 1 ? entries[0].name : plural(entries.length)} on ${where}`}
      action="Compress"
      disabled={typing || problem !== null || blocked || (there && !(agreed && guard.passed))}
      onSubmit={() => api.compressServerFiles(serverId, dir, entries.map((e) => e.name), to.path, archive, agreed).then(onStarted)}
      onClose={onClose}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <LabeledField label="Archive name" note={problem ? <span className="text-destructive">{problem}</span> : <span className="break-all">{archive}</span>}>
          <Input ref={inputRef} autoFocus value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono text-xs md:text-xs" />
        </LabeledField>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Format</span>
          <OptionSelect label="Format" options={FORMATS} value={format} onChange={setFormat} className="text-xs" />
        </div>
      </div>
      <FolderField serverId={serverId} base={dir} home={home} value={to} onChange={setTo} onTyping={setTyping} />
      {there && (blocked ? (
        <p className="text-xs text-destructive">A folder called {archive} is in the way.</p>
      ) : (
        <label className="flex items-start gap-2 text-xs text-destructive">
          <Checkbox checked={agreed} onChange={(e) => setReplace(e.target.checked ? joinPath(to.path, archive) : '')} />
          <span className="min-w-0 break-words">{archive} already exists there. Replace it.</span>
        </label>
      ))}
      {there && !blocked && agreed && guard.field}
    </FormDialog>
  )
}

export function ExtractDialog({ serverId, where, dir, home, all, entry, onStarted, onClose }: Props & { entry: FileEntry }) {
  const [to, setTo] = useState<Listed>({ path: dir, entries: all })
  const [typing, setTyping] = useState(false)
  const [name, setName] = useState(() => {
    const base = entry.name.slice(0, entry.name.length - (archiveFormat(entry.name)?.length ?? 0)) || 'archive'
    let free = base
    for (let n = 2; all.some((e) => e.name === free); n++) free = `${base}-${n}`
    return free
  })
  const problem = nameProblem(name, to.entries.map((e) => e.name))
  return (
    <FormDialog
      wide
      title={`Extract ${entry.name}`}
      description={`On ${where}, into a new folder. Nothing that is already there changes.`}
      action="Extract"
      disabled={typing || problem !== null}
      onSubmit={() => api.extractServerArchive(serverId, dir, entry.name, to.path, name).then(onStarted)}
      onClose={onClose}
    >
      <LabeledField label="New folder" note={problem && <span className="text-destructive">{problem}</span>}>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono text-xs md:text-xs" />
      </LabeledField>
      <FolderField serverId={serverId} base={dir} home={home} value={to} onChange={setTo} onTyping={setTyping} />
    </FormDialog>
  )
}
