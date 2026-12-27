import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { api, type ServersAccount, type ServersFileAccess, type ServersSudoAccess, type ServersTreeCount } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { FileEntry } from '@/store/serverFiles'
import { CHOSEN } from '../menuStyle'
import { LabeledField } from '../parts'
import { SegmentedSwitch } from '../SegmentedSwitch'
import { isSystemPath, joinPath, plural, type Place } from './fileInfo'
import { FormDialog } from './FormDialog'
import { useAccount } from './useAccount'

const WHO = ['Owner', 'Group', 'Others']
const WHAT = ['Read', 'Write', 'Execute']
const PRESETS = ['777', '755', '750', '700', '644', '640', '600']
const SCOPES = [
  { id: '', label: 'Files and directories' },
  { id: 'files', label: 'Files only' },
  { id: 'folders', label: 'Directories only' },
]
const octal = (perm: number) => perm.toString(8).padStart(3, '0')
const KINDS: { id: 'name' | 'id'; label: string }[] = [
  { id: 'name', label: 'Name (User/Group)' },
  { id: 'id', label: 'Numeric (UID/GID)' },
]

const called = (name: string, id: string, unit: 'UID' | 'GID') => (name === id ? `${unit} ${id}, no name` : `${name} (${unit} ${id})`)
// One value for all, or how many there are.
const shared = (values: string[]) => {
  const all = [...new Set(values.filter(Boolean))]
  return all.length > 2 ? `${all.length} different` : all.join(', ')
}

function AccountField({ label, example, value, unit, account, disabled, onChange }: {
  label: string
  example: string
  value: string
  unit: 'UID' | 'GID'
  account: ServersAccount | null
  disabled: boolean
  onChange: (value: string) => void
}) {
  const note = !value
    ? 'Empty: no change'
    : !account ? 'Checking…' : account.problem ? <span role="alert" className="break-words text-destructive">{account.problem}</span> : called(account.name, account.id, unit)
  return (
    <LabeledField label={label} note={note}>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
        placeholder={example}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className="font-mono text-xs md:text-xs"
      />
    </LabeledField>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function Change({ from, to }: { from: string; to: string }) {
  if (!to || to === from) return <span>{from || 'Unknown'} <span className="text-muted-foreground">(no change)</span></span>
  return <span><span className="text-muted-foreground">{from || 'Unknown'} → </span><span className="font-semibold">{to}</span></span>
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
  const [numeric, setNumeric] = useState(false)
  const [recursive, setRecursive] = useState(false)
  const [scope, setScope] = useState('')
  const [admin, setAdmin] = useState(false)
  // null while the server is asked.
  const [sudo, setSudo] = useState<ServersSudoAccess | null>(null)
  const [password, setPassword] = useState('')
  const [count, setCount] = useState<ServersTreeCount | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const names = entries.map((e) => e.name)
  const [asked] = useState(names)
  useEffect(() => {
    let left = false
    const none = { items: [], user: '', root: false, canElevate: false }
    api.serverFileAccess(server.id, dir, asked).catch((e) => ({ ...none, problem: String(e) })).then((a) => !left && setAccess(a))
    return () => {
      left = true
    }
  }, [server.id, dir, asked])
  const toOwner = useAccount(server.id, owner, false, numeric)
  const toGroup = useAccount(server.id, group, true, numeric)
  // What is typed counts only once the server knows it.
  const unknownAccount = (owner !== '' && !toOwner?.id) || (group !== '' && !toGroup?.id)
  const newOwner = toOwner?.id ? called(toOwner.name, toOwner.id, 'UID') : owner && '?'
  const newGroup = toGroup?.id ? called(toGroup.name, toGroup.id, 'GID') : group && '?'
  const switchTo = (kind: 'name' | 'id') => {
    const byID = kind === 'id'
    if (byID === numeric) return
    setOwner((byID ? toOwner?.id : toOwner?.name) ?? '')
    setGroup((byID ? toGroup?.id : toGroup?.name) ?? '')
    setNumeric(byID)
  }

  const valid = /^[0-7]{3,4}$/.test(text)
  const perm = valid ? parseInt(text, 8) : 0
  const edit = (next: string) => {
    setText(next)
    setTouched(true)
  }
  const mode = touched && valid ? text : ''
  const folders = entries.some((e) => e.type === 'dir')
  const locked = recursive && scope !== 'files' && mode !== '' && (perm & 0o100) === 0
  const items = access?.items ?? []
  const now = (value: string) => (access ? value || 'Unknown' : 'Reading…')
  const nowOwner = shared(items.map((i) => i.owner && called(i.owner, i.uid, 'UID')))
  const nowGroup = shared(items.map((i) => i.group && called(i.group, i.gid, 'GID')))
  const nowMode = shared(entries.map((e, i) => items[i]?.mode || octal(e.perm)))
  const system = isSystemPath(dir)
  const reached = count && [
    scope !== 'folders' && plural(count.files, 'file'),
    scope !== 'files' && (count.folders === 1 ? '1 directory' : `${count.folders} directories`),
    // Permissions pass links by; owners are set on the link itself.
    scope !== 'folders' && (owner || group) && count.links > 0 && plural(count.links, 'link'),
  ].filter(Boolean).join(', ')

  const asksPassword = admin && sudo?.state === 'password'
  const checkSudo = () => {
    setSudo(null)
    api.checkServerSudo(server.id).catch((e) => ({ state: '', problem: String(e) })).then(setSudo)
  }
  const noSudo = !access || !server.id || access.canElevate
    ? ''
    : access.root ? `Not needed, you are signed in as ${access.user}` : access.problem ? 'Not available on this server' : 'sudo is not installed on this server'

  const submit = async () => {
    if (!confirming && (recursive || system)) {
      setCount(recursive ? await api.countServerTree(server.id, dir, names) : null)
      setConfirming(true)
      return false
    }
    try {
      await api.changeServerFileAccess(server.id, dir, names, { mode, owner, group, numeric, recursive, scope: recursive ? scope : '', admin }, asksPassword ? password : '')
      // What is there now, not what was asked for.
      const after = await api.serverFileAccess(server.id, dir, names.slice(0, 1)).then((a) => a.items[0], () => undefined)
      toast.success(`Changed ${names.length === 1 ? names[0] : plural(names.length)}${recursive ? ' and what is in it' : ''}${admin && server.id ? ' with sudo' : ''}`, {
        description: after?.owner && `Now ${after.mode}, ${called(after.owner, after.uid, 'UID')}, ${called(after.group, after.gid, 'GID')}`,
        position: 'bottom-center',
      })
    } catch (e) {
      if (admin && server.id) {
        setPassword('')
        // It may want a password by now.
        if (!asksPassword) checkSudo()
      }
      throw e
    } finally {
      onDone()
    }
  }
  const passwordField = asksPassword && (
    <LabeledField label={`Password of ${access?.user || 'this user'} for sudo`} note="Used for this change only. It is not saved.">
      <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" autoFocus={!confirming} />
    </LabeledField>
  )
  // Never goes on without sudo once that was asked for.
  const notElevated = admin && server.id !== '' && (sudo === null || (sudo.state !== 'ready' && !(asksPassword && password)))

  const scoped = { '': 'files and directories', files: 'files only', folders: 'directories only' }[scope]
  const preview = (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
      <Row label="Selected">
        <span className="font-mono text-[11px] break-all">{names.length === 1 ? joinPath(dir, names[0]) : dir}</span>
        {names.length > 1 && <span className="text-muted-foreground"> {names.length} items: {names.slice(0, 4).join(', ')}{names.length > 4 && ', …'}</span>}
      </Row>
      {!access?.problem && <Row label="Owner"><Change from={now(nowOwner)} to={newOwner} /></Row>}
      {!access?.problem && <Row label="Group"><Change from={now(nowGroup)} to={newGroup} /></Row>}
      <Row label="Permissions"><Change from={nowMode} to={mode && octal(perm)} /></Row>
      {server.id !== '' && <Row label="Sudo">{admin ? 'Enabled' : 'Disabled'}</Row>}
      {server.id === '' && admin && <Row label="Administrator">Enabled</Row>}
      {folders && <Row label="Recursive">{recursive ? `Enabled, ${scoped}` : 'Disabled'}</Row>}
      {confirming && count && <Row label="Changes">{count.complete ? '' : 'At least '}{reached}</Row>}
    </dl>
  )

  if (confirming) {
    return (
      <FormDialog
        wide
        destructive
        title={recursive ? 'Apply recursively?' : 'Change a system folder?'}
        description={<>To {names.length === 1 ? names[0] : `${names.length} selected items`} in <span className="font-mono text-xs">{dir}</span> on {server.id ? server.name : 'this computer'}. This cannot be undone.</>}
        action={recursive ? 'Apply to all' : 'Apply'}
        disabled={(system && typed !== server.name) || notElevated}
        back={() => setConfirming(false)}
        onSubmit={submit}
        onClose={onClose}
      >
        <div className="text-xs">{preview}</div>
        <p className="text-xs text-muted-foreground">Links are not followed, so nothing outside the selection changes.</p>
        {passwordField}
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
      action={recursive || system ? 'Review' : 'Apply'}
      disabled={!valid || (!mode && !owner && !group) || unknownAccount || notElevated}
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
            <dl aria-label="Current ownership" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto_auto] gap-x-3 text-xs">
              {[
                ['Current owner', shared(items.map((i) => i.owner))],
                ['Current group', shared(items.map((i) => i.group))],
                ['UID', shared(items.map((i) => i.uid))],
                ['GID', shared(items.map((i) => i.gid))],
                ['Permissions', nowMode],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="truncate font-medium" title={value}>{now(value)}</dd></div>
              ))}
            </dl>
            <div className="w-fit"><SegmentedSwitch label="Change ownership by" options={KINDS} value={numeric ? 'id' : 'name'} onChange={switchTo} /></div>
            <div className="grid grid-cols-2 items-start gap-2">
              <AccountField label={numeric ? 'New UID (chown)' : 'New owner (chown)'} example={numeric ? '1000' : 'ubuntu'} value={owner} unit="UID" account={toOwner} disabled={!access} onChange={setOwner} />
              <AccountField label={numeric ? 'New GID (chgrp)' : 'New group (chgrp)'} example={numeric ? '33' : 'www-data'} value={group} unit="GID" account={toGroup} disabled={!access} onChange={setGroup} />
            </div>
          </>
        )}
      </section>

      {(folders || server.id || access?.canElevate) && (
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
          {server.id ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <label className={cn('flex w-fit items-center gap-2', !access?.canElevate && 'text-muted-foreground')}>
                    <Checkbox
                      checked={admin}
                      disabled={!access?.canElevate}
                      onChange={(e) => {
                        setAdmin(e.target.checked)
                        setPassword('')
                        if (e.target.checked) checkSudo()
                      }}
                    />
                    Use sudo privileges
                  </label>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-72">
                  Use elevated privileges to change permissions or ownership of files that require administrator access.
                </TooltipContent>
              </Tooltip>
              {noSudo && <p className="pl-6 text-muted-foreground">{noSudo}</p>}
              {admin && sudo === null && <p role="status" className="pl-6 text-muted-foreground">Checking sudo…</p>}
              {admin && sudo?.problem && <p role="alert" className="pl-6 text-destructive">Sudo cannot be used: {sudo.problem}</p>}
              {passwordField && <div className="pl-6">{passwordField}</div>}
            </>
          ) : access?.canElevate && (
            <label className="flex items-center gap-2">
              <Checkbox checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
              <span>Use administrator rights <span className="text-muted-foreground">(the system asks for your password, signed in as {access.user})</span></span>
            </label>
          )}
        </div>
      )}

      <section aria-label="Preview" className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
        <h3 className="mb-1 font-medium">Preview</h3>
        {preview}
      </section>
    </FormDialog>
  )
}
