import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, CornerLeftUp, Ellipsis, Eye, EyeOff, Monitor,
  Pencil, RefreshCw, Server as ServerIcon, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuShortcut, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { ALL_COLUMNS, DEFAULT_LAYOUT, shownColumns, useFileColumns, type ColumnId, type Layout } from '@/store/fileColumns'
import { canHide, otherSide, showsHidden, useServerFiles, type FileEntry, type Side } from '@/store/serverFiles'
import { serverById, useServersStore, type Server } from '@/store/servers'
import { allApps, useInstalledApps, useOpenWith } from '@/store/openWith'
import { useUIStore } from '@/store/ui'
import { ConnectionButton } from '../ConnectionButton'
import { connectionHealth, formatBytes, isReachable } from '../health'
import { OptionSelect } from '../OptionSelect'
import { FilterInput, HealthLabel } from '../parts'
import { crumbs, fileLook, filterEntries, isFolder, isRoot, parentPath, placeKind, placeOf, plural, sortEntries } from './fileInfo'
import { actionsMenu, openCommand, paneMenu, smartMenu, type Command, type MenuEntry } from './paneActions'
import { openWithMenu } from './openWithMenu'
import { PlacesMenu } from './PlacesMenu'
import { SmartPathInput } from './SmartPathInput'
import { FileColumnsButton } from './FileColumnsButton'
import { columnGrid, FILE_COLUMNS, FIXED_COLUMNS, FIXED_SORTS, FIXED_WIDTHS } from './fileColumns'
import { ListHeader } from './ListHeader'
import { resolveTyped } from './typedPath'

const ROW = 33
// Shorter lists are drawn whole; the rest only around what is in view.
const WHOLE = 200
const AROUND = 20
const GRID = 'grid [grid-template-columns:inherit] gap-x-3 px-4'
const DRAG_TYPE = 'application/x-nemesis-files'
// A drag's data cannot be read until it is dropped, so its origin is kept here.
let dragFrom: Side | null = null

type Props = { side: Side; onCommand: (side: Side, command: Command, entries: FileEntry[]) => void; onDropFrom: (from: Side) => void }

export function FilePane({ side, onCommand, onDropFrom }: Props) {
  const pane = useServerFiles((s) => s.panes[side])
  const { setServer, refresh } = useServerFiles.getState()
  const servers = useServersStore((s) => s.servers)
  const server = serverById(servers, pane.serverId ?? '')
  const status = useServersStore((s) => (pane.serverId ? s.status[pane.serverId] : undefined))
  const online = isReachable(status)

  // Read when the panel appears, when another server is chosen and when the
  // connection comes back.
  const serverId = server?.id
  useEffect(() => {
    if (serverId && online) void refresh(side)
  }, [serverId, online, side, refresh])

  return (
    <section aria-label={`${side === 'left' ? 'Left' : 'Right'} panel`} className="@container flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <ServerIcon className="size-4 shrink-0 text-primary" aria-hidden />
        <OptionSelect
          label={side === 'left' ? 'Left server' : 'Right server'}
          size="sm"
          className="max-w-44 font-semibold"
          placeholder="Choose a server"
          options={servers.map((s) => ({ id: s.id, label: s.name }))}
          value={server?.id ?? ''}
          onChange={(id) => setServer(side, id)}
        />
        {server && <span className="text-xs"><HealthLabel status={status} /></span>}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {server && online && <PaneTools side={side} onCommand={onCommand} />}
          {server && <ConnectionButton server={server} />}
        </div>
      </div>
      {!server ? (
        <Notice>Choose a server to browse its files.</Notice>
      ) : !online ? (
        <NotConnected server={server} />
      ) : (
        <FileList key={server.id} side={side} onCommand={onCommand} onDropFrom={onDropFrom} />
      )}
    </section>
  )
}

// A panel of the FTP / SFTP window. closed takes the place of the files while
// there is no connection.
export function TransferPane({ side, closed, title, ...actions }: Props & {
  closed?: React.ReactNode
  // Takes the place of the name.
  title?: React.ReactNode
}) {
  const serverId = useServerFiles((s) => s.panes[side].serverId)
  const servers = useServersStore((s) => s.servers)
  const local = serverId === ''
  const Icon = local ? Monitor : ServerIcon
  const place = local ? 'This computer' : (placeOf(servers, serverId)?.name ?? 'Remote server')
  return (
    <section aria-label={title ? (side === 'first' ? 'Left panel' : 'Right panel') : local ? 'This computer' : 'Remote server'} data-side={side} className="@container flex h-full min-w-0 flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Icon className="size-4 shrink-0 text-primary" aria-hidden />
        {title ?? <h2 className="truncate text-xs font-semibold">{place}</h2>}
        {!closed && (
          <div className={cn('ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5', title ? 'basis-full' : 'basis-80')}>
            <TransferTools side={side} place={place} onCommand={actions.onCommand} />
          </div>
        )}
      </div>
      {closed ?? <FileList key={serverId} side={side} {...actions} />}
    </section>
  )
}

function TransferTools({ side, place, onCommand }: Pick<Props, 'side' | 'onCommand'> & { place: string }) {
  const pane = useServerFiles((s) => s.panes[side])
  const { patch } = useServerFiles.getState()
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const target = useTarget(side)
  const toServer = useToServer(side)
  const selected = pane.entries.filter((e) => pane.selected.includes(e.name))
  const kind = placeKind(pane.serverId)
  const menu = paneMenu(selected, target, readOnly, kind, [], toServer)
  const tools = (['newFile', 'newFolder', 'rename', 'delete', 'copy'] as Command[]).flatMap((c) => menu.filter((i) => i !== '-' && 'command' in i && i.command === c))
  return (
    <>
      <FilterInput value={pane.query} onChange={(query) => patch(side, { query, selected: [], anchor: null })} placeholder="Search this folder" />
      <HiddenButton side={side} />
      <FileColumnsButton side={pane.serverId === '' ? 'local' : 'remote'} place={place} />
      {tools.map((i) =>
        i === '-' || !('command' in i) ? null : i.command === 'copy' ? (
          <Fragment key="copy">
            <ActionsMenu entries={actionsMenu(selected, target, readOnly, kind, [], toServer)} onCommand={(c) => onCommand(side, c, selected)}>
              <Button variant="ghost" size="icon-xs" aria-label="Actions" title="Actions">
                <Ellipsis />
              </Button>
            </ActionsMenu>
            <Button size="sm" className="text-xs" disabled={i.disabled} onClick={() => onCommand(side, 'copy', selected)}>
              <i.icon />
              {i.label}
            </Button>
          </Fragment>
        ) : (
          <Button key={i.command} variant="ghost" size="icon-xs" aria-label={i.label} title={i.label} disabled={i.disabled} onClick={() => onCommand(side, i.command, selected)}>
            <i.icon />
          </Button>
        ),
      )}
    </>
  )
}

function HiddenButton({ side }: { side: Side }) {
  const shown = useServerFiles((s) => showsHidden(s, side))
  const label = shown ? 'Hide hidden files' : 'Show hidden files'
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={label} aria-keyshortcuts="Control+H" onClick={() => useServerFiles.getState().toggleHidden(side)}>
      {shown ? <Eye /> : <EyeOff />}
    </Button>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">{children}</div>
  )
}

function NotConnected({ server }: { server: Server }) {
  const status = useServersStore((s) => s.status[server.id])
  const { setView, select } = useServersStore.getState()
  if (!status) return <Notice>Checking the connection…</Notice>
  return (
    <Notice>
      <p>Files are available once {server.name} is connected.</p>
      <p className="text-xs">{connectionHealth(status).detail}</p>
      {(status.needs || status.state.startsWith('hostkey')) && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            select(server.id)
            setView('all')
          }}
        >
          Open server details to sign in
        </Button>
      )}
    </Notice>
  )
}

// Whether a copy to the other panel changes a server.
function useToServer(side: Side): boolean {
  return useServerFiles((s) => !!s.panes[otherSide(side)].serverId)
}

function useTarget(side: Side): string | null {
  const own = useServerFiles((s) => s.panes[side].serverId)
  const other = useServerFiles((s) => s.panes[otherSide(side)])
  const servers = useServersStore((s) => s.servers)
  const linked = useServerFiles((s) => s.links[other.serverId ?? '']?.state === 'connected')
  const online = useServersStore((s) => isReachable(s.status[other.serverId ?? '']))
  const there = other.serverId === '' || linked || online
  // Nothing is copied from this computer to itself.
  if (own === '' && other.serverId === '') return null
  return other.loaded && there ? (placeOf(servers, other.serverId)?.name ?? null) : null
}

function PaneTools({ side, onCommand }: Pick<Props, 'side' | 'onCommand'>) {
  const pane = useServerFiles((s) => s.panes[side])
  const { patch } = useServerFiles.getState()
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const target = useTarget(side)
  const selected = pane.entries.filter((e) => pane.selected.includes(e.name))
  return (
    <>
      <FilterInput value={pane.query} onChange={(query) => patch(side, { query, selected: [], anchor: null })} placeholder="Filter files" />
      <ActionsMenu entries={actionsMenu(selected, target, readOnly)} onCommand={(c) => onCommand(side, c, selected)}>
        <Button variant="outline" size="sm" className="text-xs">
          Actions
          <ChevronDown />
        </Button>
      </ActionsMenu>
    </>
  )
}

function ActionsMenu({ entries, onCommand, children }: { entries: MenuEntry[]; onCommand: (command: Command) => void; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {entries.map((e, i) => {
          if (e === '-') return <DropdownMenuSeparator key={i} />
          if ('items' in e) {
            return (
              <DropdownMenuSub key={e.label}>
                <DropdownMenuSubTrigger disabled={e.disabled} className="data-disabled:pointer-events-none data-disabled:opacity-50">
                  <e.icon />
                  {e.label}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {e.items.flatMap((s) => s === '-' ? [] : [(
                    <DropdownMenuItem key={s.command} onSelect={() => onCommand(s.command)}>
                      <s.icon />
                      {s.label}
                    </DropdownMenuItem>
                  )])}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )
          }
          return (
            <DropdownMenuItem key={e.command} disabled={e.disabled} onSelect={() => onCommand(e.command)}>
              <e.icon />
              {e.label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PathBar({ side }: { side: Side }) {
  const pane = useServerFiles((s) => s.panes[side])
  const { go, back, forward, refresh } = useServerFiles.getState()
  const endRef = useRef<HTMLDivElement>(null)
  // The folder the path is being edited in; moving on from it ends that.
  const [editing, setEditing] = useState<string | null>(null)
  const place = `${pane.serverId}:${pane.path}`
  const edit = () => setEditing(place)
  // The folder itself matters more than where its path begins.
  useEffect(() => {
    if (endRef.current) endRef.current.scrollLeft = endRef.current.scrollWidth
  }, [pane.path, editing])
  const nav = [
    { label: 'Back', icon: ArrowLeft, disabled: pane.back.length === 0, run: () => back(side) },
    { label: 'Forward', icon: ArrowRight, disabled: pane.forward.length === 0, run: () => forward(side) },
    { label: 'Parent folder', icon: ArrowUp, disabled: isRoot(pane.path) || !pane.path, run: () => go(side, parentPath(pane.path)) },
    { label: 'Refresh', icon: RefreshCw, disabled: pane.loading, run: () => refresh(side) },
  ]
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
      {nav.map(({ label, icon: Icon, disabled, run }) => (
        <Button key={label} variant="ghost" size="icon-xs" aria-label={label} title={label} disabled={disabled} onClick={() => void run()}>
          <Icon className={label === 'Refresh' && pane.loading ? 'animate-spin' : undefined} />
        </Button>
      ))}
      {editing === place ? (
        <PathInput side={side} onClose={() => setEditing(null)} />
      ) : (
        <div className="group/path ml-1 flex h-7 min-w-0 flex-1 items-center rounded-md border border-transparent hover:border-border hover:bg-muted/40">
          <div ref={endRef} className="min-w-0 overflow-x-auto [scrollbar-width:none]">
            <nav aria-label="Path" className="flex w-max items-center text-xs">
              {pane.path &&
                crumbs(pane.path).map((c, i, all) => (
                  <span key={c.path} className="flex items-center">
                    {i > 1 && <ChevronRight className="size-3 text-muted-foreground" aria-hidden />}
                    <button
                      type="button"
                      aria-current={i === all.length - 1 ? 'page' : undefined}
                      title={i === all.length - 1 ? 'Click to type a path' : undefined}
                      onClick={() => (i === all.length - 1 ? edit() : void go(side, c.path))}
                      className={cn(
                        'rounded px-1 py-0.5 whitespace-pre hover:bg-muted hover:text-foreground',
                        i === all.length - 1 ? 'font-medium' : 'text-muted-foreground',
                      )}
                    >
                      {c.name}
                    </button>
                  </span>
                ))}
            </nav>
          </div>
          <button
            type="button"
            aria-label="Edit path"
            title="Click to type a path"
            disabled={pane.serverId === null}
            onClick={edit}
            className="group/edit flex h-full min-w-6 flex-1 cursor-text items-center pl-1.5 outline-none"
          >
            <Pencil className="size-3 text-muted-foreground opacity-0 group-hover/path:opacity-100 group-focus-visible/edit:opacity-100" aria-hidden />
          </button>
        </div>
      )}
      {pane.serverId && (side === 'left' || side === 'right') && <PlacesMenu serverId={pane.serverId} path={pane.path} onGo={(to) => void go(side, to)} />}
    </div>
  )
}

function PathInput({ side, onClose }: { side: Side; onClose: () => void }) {
  const { path, home, serverId } = useServerFiles((s) => s.panes[side])
  const [text, setText] = useState(path)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { visit, stay } = useServerFiles.getState()
  const cancel = () => {
    if (busy) stay(side)
    onClose()
  }
  const submit = async (typed: string) => {
    if (busy) return
    setText(typed)
    if (!typed.trim()) return setError('Type a path, such as /home')
    const to = resolveTyped(typed.trim(), path, home)
    setBusy(true)
    setError('')
    const problem = await visit(side, to)
    if (!problem) return onClose()
    setBusy(false)
    setError(`${to}: ${problem}`)
  }
  return (
    <div className="relative ml-1 flex min-w-0 flex-1">
      <SmartPathInput
        label="Path"
        serverId={serverId ?? ''}
        base={path}
        home={home}
        value={text}
        onChange={(next) => {
          setText(next)
          setError('')
        }}
        onGo={(typed) => void submit(typed)}
        enterGoes
        onEscape={cancel}
        onBlur={cancel}
        busy={busy}
        invalid={error !== ''}
        autoSelect
        className="h-7 px-1.5 text-xs md:text-xs"
      />
      {error && (
        <p role="alert" className="absolute inset-x-0 top-full z-20 mt-1 rounded-md border border-destructive/40 bg-popover px-2 py-1.5 text-xs break-words text-destructive shadow-md">
          {error}
        </p>
      )}
    </div>
  )
}

function FileList({ side, onCommand, onDropFrom }: Props) {
  const pane = useServerFiles((s) => s.panes[side])
  const { patch, go, toggleHidden } = useServerFiles.getState()
  const withHidden = useServerFiles((s) => showsHidden(s, side))
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const target = useTarget(side)
  const toServer = useToServer(side)
  const kind = placeKind(pane.serverId)
  const menu = (entries: FileEntry[]) => paneMenu(entries, target, readOnly, kind)
  const listRef = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(0)
  const [dropping, setDropping] = useState(false)
  const own = canHide(side) ? (pane.serverId === '' ? 'local' : 'remote') : undefined
  const saved = useFileColumns((s) => (own ? s[own] : null))
  const { setSort, setWidths, move } = useFileColumns.getState()
  const columns = useMemo(() => (saved ? shownColumns(saved) : FIXED_COLUMNS), [saved])
  // The widths while a border is dragged.
  const [draft, setDraft] = useState<Layout['widths'] | null>(null)
  const widths = draft ?? saved?.widths ?? FIXED_WIDTHS
  const wanted = saved?.sort ?? pane.sort
  // Nobody can tell what a list is sorted by when that column is hidden.
  const sort = columns.includes(wanted.key) ? wanted : DEFAULT_LAYOUT.sort
  const seen = useMemo(() => (withHidden ? pane.entries : pane.entries.filter((e) => !e.hidden)), [pane.entries, withHidden])
  const rows = useMemo(() => sortEntries(filterEntries(seen, pane.query), sort), [seen, pane.query, sort])
  const unseen = pane.entries.length - seen.length
  const unseenFound = rows.length === 0 && unseen > 0 && filterEntries(pane.entries, pane.query).length > 0
  const chosen = useMemo(() => new Set(pane.selected), [pane.selected])
  const selected = rows.filter((e) => chosen.has(e.name))
  const run = (command: Command, entries: FileEntry[]) => onCommand(side, command, entries)
  const open = (e: FileEntry) => {
    if (e.type === 'other') return
    if (isFolder(e) || kind === 'server') run(openCommand(e), [e])
    else if (kind !== 'ftp') run('openFile', [e])
  }
  const single = own && selected.length === 1 ? selected[0].name : ''
  const { apps, systemDefaults } = useInstalledApps()
  const { defaults, added } = useOpenWith()
  const withApps = single ? openWithMenu(single, kind, { apps: allApps(apps, added), systemDefaults, defaults }) : []
  useEffect(() => {
    // Without them the menu still has what is built in.
    if (pane.serverId === '') void useInstalledApps.getState().load().catch(() => {})
  }, [pane.serverId])
  const up = () => !isRoot(pane.path) && void go(side, parentPath(pane.path))

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: 0 })
  }, [pane.path])

  // The row on top stays there when hidden files come or go above it.
  const topRef = useRef(0)
  const drawnRef = useRef({ rows, withHidden })
  useLayoutEffect(() => {
    const before = drawnRef.current
    drawnRef.current = { rows, withHidden }
    const list = listRef.current
    if (!list || before.withHidden === withHidden || topRef.current === 0) return
    const places = new Map(rows.map((e, i) => [e.name, i]))
    const top = Math.max(0, Math.floor(topRef.current / ROW) - (isRoot(pane.path) ? 0 : 1))
    const stay = before.rows.flatMap((e, i) => (places.has(e.name) ? [i] : []))
    const was = stay.find((i) => i >= top) ?? stay.at(-1)
    if (was === undefined) return
    list.scrollTop = Math.max(0, topRef.current + (places.get(before.rows[was].name)! - was) * ROW)
    topRef.current = list.scrollTop
    setScrolled(list.scrollTop)
  }, [rows, withHidden, pane.path])

  const whole = rows.length <= WHOLE
  const first = whole ? 0 : Math.max(0, Math.floor(scrolled / ROW) - AROUND)
  const last = whole ? rows.length : Math.min(rows.length, first + 2 * AROUND + Math.ceil(window.innerHeight / ROW))

  const range = (to: string) => {
    const a = rows.findIndex((e) => e.name === pane.anchor)
    const b = rows.findIndex((e) => e.name === to)
    return a < 0 ? [to] : rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((e) => e.name)
  }
  const pick = (name: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (e.shiftKey) patch(side, { selected: range(name), anchor: pane.anchor ?? name })
    else if (e.ctrlKey || e.metaKey) {
      patch(side, { selected: chosen.has(name) ? pane.selected.filter((n) => n !== name) : [...pane.selected, name], anchor: name })
    } else patch(side, { selected: [name], anchor: name })
  }
  const nameAt = (e: { target: EventTarget }) => (e.target as HTMLElement).closest<HTMLElement>('[data-name]')?.dataset.name

  const onKeyDown = (e: KeyboardEvent) => {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey
    const commands: Record<string, Command> = { F2: 'rename', Delete: 'delete', F5: 'refresh' }
    const command = commands[e.key]
    if (command && plain) {
      const item = menu(selected).find((i) => i !== '-' && 'command' in i && i.command === command)
      if (item && item !== '-' && !item.disabled) run(command, selected)
    } else if (e.key === 'Enter' && plain) {
      if (selected.length === 1) open(selected[0])
    } else if ((e.key === 'Backspace' && plain) || (e.key === 'ArrowUp' && e.altKey)) up()
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) patch(side, { selected: rows.map((r) => r.name) })
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain && rows.length > 0) {
      const current = selected.length > 0 ? rows.indexOf(e.key === 'ArrowUp' ? selected[0] : selected[selected.length - 1]) : -1
      const next = Math.max(0, Math.min(rows.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))
      const { name } = rows[next]
      patch(side, e.shiftKey ? { selected: [...new Set([...pane.selected, name])] } : { selected: [name], anchor: name })
      const list = listRef.current
      if (list) {
        // The header stays on top of the list, and ".." comes before the first row.
        const top = (next + (isRoot(pane.path) ? 0 : 1)) * ROW
        if (top < list.scrollTop) list.scrollTop = top
        else if (top + 2 * ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + 2 * ROW - list.clientHeight
      }
    } else return
    e.preventDefault()
  }
  const accepts = (e: React.DragEvent) => dragFrom === otherSide(side) && target !== null && (!readOnly || pane.serverId === '') && e.dataTransfer.types.includes(DRAG_TYPE)
  const bytes = selected.reduce((sum, e) => sum + (e.type === 'file' ? e.size : 0), 0)

  return (
    <>
      <PathBar side={side} />
      {pane.error && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          <span className="min-w-0 flex-1 break-words">{pane.error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => patch(side, { error: null })}><X className="size-3.5" /></button>
        </div>
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={listRef}
            id={`server-files-${side}`}
            data-file-drop-target={readOnly || pane.serverId === '' ? undefined : ''}
            role="grid"
            aria-label={`Files in ${pane.path}`}
            aria-multiselectable
            aria-rowcount={rows.length}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onScroll={(e) => {
              topRef.current = e.currentTarget.scrollTop
              if (!whole) setScrolled(topRef.current)
            }}
            onClick={(e: MouseEvent) => !(e.target as HTMLElement).closest('[role=row]') && patch(side, { selected: [], anchor: null })}
            onContextMenu={(e: MouseEvent) => {
              const name = nameAt(e)
              if (!name) patch(side, { selected: [], anchor: null })
              else if (!chosen.has(name)) patch(side, { selected: [name], anchor: name })
            }}
            onDragOver={(e) => {
              if (!accepts(e)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              setDropping(true)
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
            onDrop={(e) => {
              setDropping(false)
              if (!accepts(e)) return
              e.preventDefault()
              onDropFrom(otherSide(side))
            }}
            className={cn(
              'min-h-0 flex-1 overflow-auto text-xs outline-none [overflow-anchor:none] select-none [&.file-drop-target-active]:bg-primary/10 [&.file-drop-target-active]:ring-2 [&.file-drop-target-active]:ring-primary [&.file-drop-target-active]:ring-inset',
              dropping && 'bg-primary/10 ring-2 ring-primary ring-inset',
            )}
          >
            <div style={columnGrid(columns, widths)}>
              <ListHeader
                className={GRID}
                columns={columns}
                sorts={own ? ALL_COLUMNS : FIXED_SORTS}
                sort={sort}
                onSort={(next) => (own ? setSort(own, next) : patch(side, { sort: next }))}
                layout={own && {
                  widths,
                  onResize: (next, done) => {
                    setDraft(done ? null : next)
                    if (done) setWidths(own, next)
                  },
                  onMove: (id, to) => move(own, id, to),
                }}
              />
              {!isRoot(pane.path) && pane.path && (
                <div role="row" className={cn(GRID, 'h-[33px] cursor-default items-center border-b border-border transition-colors hover:bg-muted/50')} onDoubleClick={up}>
                  <div role="gridcell" style={{ gridColumn: columns.indexOf('name') + 1 }} className="flex items-center gap-2 text-muted-foreground" title="Parent folder">
                    <CornerLeftUp className="size-4" aria-hidden />
                    ..
                  </div>
                </div>
              )}
              <div style={{ height: first * ROW }} />
              {rows.slice(first, last).map((e) => (
                <FileRow
                  key={e.name}
                  entry={e}
                  columns={columns}
                  fixed={!own}
                  selected={chosen.has(e.name)}
                  dimmed={e.hidden && canHide(side)}
                  onClick={(ev) => pick(e.name, ev)}
                  onDoubleClick={() => open(e)}
                  onDragStart={(ev) => {
                    if (!chosen.has(e.name)) patch(side, { selected: [e.name], anchor: e.name })
                    dragFrom = side
                    ev.dataTransfer.effectAllowed = 'copy'
                    // WebKitGTK delivers no drop for a drag without data.
                    ev.dataTransfer.setData(DRAG_TYPE, side)
                  }}
                  onDragEnd={() => {
                    dragFrom = null
                  }}
                />
              ))}
              <div style={{ height: (rows.length - last) * ROW }} />
              {rows.length === 0 && unseenFound && pane.loaded ? (
                <div className="flex flex-col items-center gap-3 px-3 py-8 text-sm text-muted-foreground">
                  {pane.query ? 'Only hidden files match.' : 'This folder has only hidden files.'}
                  <Button size="sm" variant="outline" className="text-xs" onClick={() => toggleHidden(side)}>
                    <Eye />
                    Show hidden files
                  </Button>
                </div>
              ) : rows.length === 0 && (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  {pane.loading || !pane.loaded ? (pane.error ? '' : 'Loading…') : pane.query ? 'No files match.' : pane.error ? '' : 'This folder is empty.'}
                </p>
              )}
            </div>
          </div>
        </ContextMenuTrigger>
        <PaneMenu {...(own ? smartMenu(selected, target, readOnly, kind, withApps, toServer) : { entries: menu(selected) })} target={target} onCommand={(c) => (c === 'open' && selected[0] ? open(selected[0]) : run(c, selected))} />
      </ContextMenu>
      <div className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-1.5 text-xs text-muted-foreground tabular-nums">
        {pane.query ? `${rows.length} of ${plural(seen.length)}` : plural(seen.length)}
        {unseen > 0 && <span>· {unseen} hidden</span>}
        {selected.length > 0 && <span>· {selected.length} selected{bytes > 0 && `, ${formatBytes(bytes)}`}</span>}
      </div>
    </>
  )
}

function PaneMenu({ entries, notes = [], target, onCommand }: { entries: MenuEntry[]; notes?: string[]; target: string | null; onCommand: (command: Command) => void }) {
  return (
    <ContextMenuContent className="min-w-56" collisionPadding={8}>
      {entries.map((e, i) => {
        if (e === '-') return <ContextMenuSeparator key={i} />
        if ('items' in e) {
          return (
            <ContextMenuSub key={e.label}>
              <ContextMenuSubTrigger disabled={e.disabled} className="data-disabled:pointer-events-none data-disabled:opacity-50">
                <e.icon />
                {e.label}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {e.items.map((s, n) => s === '-' ? <ContextMenuSeparator key={n} /> : (
                  <ContextMenuItem key={s.command} onSelect={() => onCommand(s.command)}>
                    {s.image ? <img src={s.image} alt="" className="size-4 object-contain" /> : <s.icon />}
                    <span className="max-w-64 truncate">{s.label}</span>
                    {s.checked && <Check className="ml-auto text-primary" aria-label="Default" />}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )
        }
        return (
          <ContextMenuItem
            key={e.command}
            disabled={e.disabled}
            variant={e.destructive ? 'destructive' : 'default'}
            title={e.command === 'copy' ? (target ? `To ${target}` : 'Open a connected server in the other panel first') : undefined}
            onSelect={() => onCommand(e.command)}
          >
            <e.icon />
            {e.label}
            {e.hint && <ContextMenuShortcut>{e.hint}</ContextMenuShortcut>}
          </ContextMenuItem>
        )
      })}
      {notes.length > 0 && <ContextMenuSeparator />}
      {notes.map((note) => <ContextMenuLabel key={note}>{note}</ContextMenuLabel>)}
    </ContextMenuContent>
  )
}

function FileRow({
  entry: e, columns, fixed, selected, dimmed, ...events
}: {
  entry: FileEntry
  columns: ColumnId[]
  fixed: boolean
  selected: boolean
  dimmed: boolean
  onClick: (e: MouseEvent) => void
  onDoubleClick: () => void
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  const { icon: Icon, tone } = fileLook(e)
  return (
    <div
      role="row"
      data-name={e.name}
      aria-selected={selected}
      draggable
      className={cn(GRID, 'h-[33px] cursor-default items-center border-b border-border transition-colors', selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50', dimmed && '*:opacity-75')}
      {...events}
    >
      {columns.map((id) => {
        if (id === 'name') {
          return (
            <div key={id} role="gridcell" className="flex min-w-0 items-center gap-2" title={e.target ? `${e.name} → ${e.target}` : e.name}>
              <Icon className={cn('size-4 shrink-0', tone)} aria-hidden />
              <span className="truncate text-sm whitespace-pre">{e.name}</span>
            </div>
          )
        }
        const { text, title, end, className } = FILE_COLUMNS[id]
        return (
          <div key={id} role="gridcell" className={cn('truncate text-muted-foreground', end && fixed && 'text-right', className)} title={title?.(e)}>{text(e)}</div>
        )
      })}
    </div>
  )
}
