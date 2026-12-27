import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { api, type ServersFileAccess, type ServersTreeCount } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { FileEntry } from '@/store/serverFiles'
import { CHOSEN } from '../menuStyle'
import { LabeledField } from '../parts'
import { isSystemPath, plural, type Place } from './fileInfo'
import { FormDialog } from './FormDialog'

const WHO = ['Owner', 'Group', 'Others']
const WHAT = ['Read', 'Write', 'Execute']
const PRESETS = ['777', '755', '750', '700', '644', '640', '600']
const SCOPES = [
  { id: '', label: 'Files and directories' },
  { id: 'files', label: 'Files only' },
  { id: 'folders', label: 'Directories only' },
]
const octal = (perm: number) => perm.toString(8).padStart(3, '0')
// The same names the backend takes.
const ACCOUNT = /^[\p{L}\p{N}_][\p{L}\p{N}_.@\\+-]*\$?$/u
const SHOWN = 200

function AccountPicker({ label, names, value, disabled, onChange }: { label: string; names: string[]; value: string; disabled: boolean; onChange: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const q = query.trim()
  const found = names.filter((n) => n.toLowerCase().includes(q.toLowerCase()))
  const custom = q !== '' && !names.includes(q)
  const pick = (name: string) => {
    onChange(name)
    setOpen(false)
    setQuery('')
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {/* Modal, as the dialog around it would not let the list scroll. */}
      <Popover modal open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" disabled={disabled} aria-label={`${label}: ${value || 'No change'}`} className="min-w-0 justify-between text-xs">
            <span className={cn('truncate', !value && 'text-muted-foreground')}>{value || 'No change'}</span>
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-52 p-0">
          <Command shouldFilter={false}>
            <CommandInput value={query} onValueChange={setQuery} placeholder="Search or type a name" aria-label={`Search ${label.toLowerCase()}`} />
            <CommandList className="mt-1 max-h-48">
              {q === '' && <CommandItem value=" none" onSelect={() => pick('')} className={cn('text-xs', !value && CHOSEN)}>No change</CommandItem>}
              {found.slice(0, SHOWN).map((n) => (
                <CommandItem key={n} value={n} onSelect={() => pick(n)} className={cn('text-xs', n === value && `${CHOSEN} data-selected:bg-primary/30`)}>{n}</CommandItem>
              ))}
              {found.length > SHOWN && <p className="px-2 py-1.5 text-[11px] text-muted-foreground">{found.length - SHOWN} more, type to narrow down</p>}
              {custom && (ACCOUNT.test(q) ? (
                <CommandItem value={` use ${q}`} onSelect={() => pick(q)} className="text-xs">Use “{q}”</CommandItem>
              ) : (
                <p className="px-2 py-1.5 text-[11px] text-destructive">Not a valid name</p>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}

function Change({ from, to }: { from: string; to: string }) {
  if (!to || to === from) return <span className="text-muted-foreground">{from}</span>
  return <span><span className="text-muted-foreground">{from} → </span><span className="font-semibold">{to}</span></span>
}

export function PermissionsDialog({
  server, dir, entries, onDone, onClose,
}: {
  server: Place
  dir: string
  entries: FileEntry[]
  // Runs whether it worked or not: some of it may have been changed.
  onDone: () => void
  onClose: () => void
}) {
  const [text, setText] = useState(octal(entries[0].perm))
  const [touched, setTouched] = useState(false)
  const [access, setAccess] = useState<ServersFileAccess | null>(null)
  const [owner, setOwner] = useState('')
  const [group, setGroup] = useState('')
  const [recursive, setRecursive] = useState(false)
  const [scope, setScope] = useState('')
  const [admin, setAdmin] = useState(false)
  const [count, setCount] = useState<ServersTreeCount | null>(null)
  const [typed, setTyped] = useState('')
  const names = entries.map((e) => e.name)
  const [asked] = useState(names)
  useEffect(() => {
    let left = false
    const none = { items: [], users: [], groups: [], user: '', root: false, canElevate: false }
    api.serverFileAccess(server.id, dir, asked).catch((e) => ({ ...none, problem: String(e) })).then((a) => !left && setAccess(a))
    return () => {
      left = true
    }
  }, [server.id, dir, asked])

  const valid = /^[0-7]{3,4}$/.test(text)
  const perm = valid ? parseInt(text, 8) : 0
  const edit = (next: string) => {
    setText(next)
    setTouched(true)
  }
  const mode = touched && valid ? text : ''
  const folders = entries.some((e) => e.type === 'dir')
  const locked = recursive && scope !== 'files' && mode !== '' && (perm & 0o100) === 0
  const current = (what: 'owner' | 'group') => {
    if (!access) return 'Reading…'
    const all = [...new Set(access.items.map((i) => i[what]).filter(Boolean))]
    return all.length > 2 ? `${plural(all.length, 'different one')}` : all.join(', ') || 'Unknown'
  }
  const system = isSystemPath(dir)
  const reached = count && [
    scope !== 'folders' && plural(count.files, 'file'),
    scope !== 'files' && (count.folders === 1 ? '1 directory' : `${count.folders} directories`),
    // Permissions pass links by; owners are set on the link itself.
    scope !== 'folders' && (owner || group) && count.links > 0 && plural(count.links, 'link'),
  ].filter(Boolean).join(', ')

  const submit = async () => {
    if (recursive && !count) {
      setCount(await api.countServerTree(server.id, dir, names))
      return false
    }
    try {
      await api.changeServerFileAccess(server.id, dir, names, { mode, owner, group, recursive, scope: recursive ? scope : '', admin })
    } finally {
      onDone()
    }
  }

  if (count) {
    return (
      <FormDialog
        wide
        destructive
        title="Apply recursively?"
        description={<>To {names.length === 1 ? names[0] : `${names.length} selected items`} in <span className="font-mono text-xs">{dir}</span> on {server.id ? server.name : 'this computer'}. This cannot be undone.</>}
        action="Apply to all"
        disabled={system && typed !== server.name}
        back={() => setCount(null)}
        onSubmit={submit}
        onClose={onClose}
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
          <dt className="text-muted-foreground">Changes</dt>
          <dd>{count.complete ? '' : 'At least '}{reached}</dd>
          <dt className="text-muted-foreground">Permissions</dt>
          <dd className="font-mono">{mode || 'No change'}</dd>
          <dt className="text-muted-foreground">Owner</dt>
          <dd className="break-words">{owner || 'No change'}</dd>
          <dt className="text-muted-foreground">Group</dt>
          <dd className="break-words">{group || 'No change'}</dd>
        </dl>
        <p className="text-xs text-muted-foreground">Links are not followed, so nothing outside the selection changes.</p>
        {locked && <p className="text-xs text-destructive">Without execute for the owner, {mode} closes the directories: their files cannot be opened any more.</p>}
        {system && (
          <LabeledField label={`This is a system folder. Type ${server.name} to confirm.`}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </LabeledField>
        )}
      </FormDialog>
    )
  }
  return (
    <FormDialog
      wide
      title="Edit permissions"
      description={entries.length === 1 ? entries[0].name : `${plural(entries.length)}, starting from ${entries[0].name}`}
      action={recursive ? 'Review' : 'Apply'}
      disabled={!valid || (!mode && !owner && !group)}
      onSubmit={submit}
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
                      onChange={() => edit(octal(perm ^ bit))}
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <LabeledField label="As a number">
          <Input
            value={text}
            onChange={(e) => edit(e.target.value.replace(/[^0-7]/g, '').slice(0, 4))}
            inputMode="numeric"
            className="w-20 font-mono text-xs md:text-xs"
          />
        </LabeledField>
        <div className="flex flex-wrap gap-1 pb-1" role="group" aria-label="Common permissions">
          {PRESETS.map((p) => (
            <Button key={p} type="button" size="xs" variant="outline" aria-pressed={text === p} className={cn('font-mono', text === p && `${CHOSEN} border-primary dark:border-primary dark:bg-primary/20`)} onClick={() => edit(p)}>{p}</Button>
          ))}
        </div>
      </div>

      <section aria-label="Ownership" className="grid min-w-0 gap-3 border-t border-border pt-3">
        <h3 className="text-xs font-semibold">Ownership</h3>
        {access?.problem ? (
          <p className="text-xs text-muted-foreground">Owners are not available here: {access.problem}</p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div className="min-w-0"><dt className="text-muted-foreground">Current owner</dt><dd className="truncate font-medium">{current('owner')}</dd></div>
              <div className="min-w-0"><dt className="text-muted-foreground">Current group</dt><dd className="truncate font-medium">{current('group')}</dd></div>
            </dl>
            <div className="grid grid-cols-2 gap-2">
              <AccountPicker label="New owner (chown)" names={access?.users ?? []} value={owner} disabled={!access} onChange={setOwner} />
              <AccountPicker label="New group (chgrp)" names={access?.groups ?? []} value={group} disabled={!access} onChange={setGroup} />
            </div>
          </>
        )}
      </section>

      {(folders || access?.canElevate) && (
        <div className="grid gap-2 border-t border-border pt-3 text-xs">
          {folders && (
            <label className="flex items-center gap-2">
              <Checkbox checked={recursive} disabled={!!access?.problem} onChange={(e) => setRecursive(e.target.checked)} />
              Apply recursively to all files and subdirectories
            </label>
          )}
          {recursive && (
            <div role="radiogroup" aria-label="Apply to" className="flex flex-wrap gap-x-4 gap-y-1 pl-6">
              {SCOPES.map((s) => (
                <label key={s.id} className="flex items-center gap-1.5">
                  <input type="radio" name="scope" className="size-3.5 appearance-none rounded-full border border-input bg-input/30 outline-none checked:border-4 checked:border-primary focus-visible:ring-2 focus-visible:ring-ring/50" checked={scope === s.id} onChange={() => setScope(s.id)} />
                  {s.label}
                </label>
              ))}
            </div>
          )}
          {locked && <p className="pl-6 text-destructive">Directories need execute to be opened. Choose files only, or a number such as 755.</p>}
          {access?.canElevate && (
            <label className="flex items-center gap-2">
              <Checkbox checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
              <span>Use administrator rights <span className="text-muted-foreground">({server.id ? 'sudo' : 'the system asks for your password'}, signed in as {access.user})</span></span>
            </label>
          )}
        </div>
      )}

      <section aria-label="Preview" className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
        <h3 className="mb-1 font-medium text-muted-foreground">Preview{recursive && ', the selected items themselves'}</h3>
        <ul className="grid gap-1">
          {entries.slice(0, 4).map((e, i) => {
            const item = access?.items[i]
            const skipped = recursive && (scope === 'files' ? e.type === 'dir' : scope === 'folders' && e.type !== 'dir')
            return (
              <li key={e.name} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
                <span className="truncate" title={e.name}>{e.name}</span>
                <span className="text-right font-mono text-[11px]">
                  <Change from={octal(e.perm)} to={skipped ? '' : mode && octal(perm)} />
                  {item?.owner && <><br /><Change from={`${item.owner}:${item.group}`} to={skipped ? '' : `${owner || item.owner}:${group || item.group}`} /></>}
                </span>
              </li>
            )
          })}
          {entries.length > 4 && <li className="text-muted-foreground">and {entries.length - 4} more</li>}
        </ul>
      </section>
    </FormDialog>
  )
}
