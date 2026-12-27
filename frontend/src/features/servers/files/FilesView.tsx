import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { api, type ServersTransferRequest } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'
import { otherSide, useServerFiles, type FileEntry, type Side } from '@/store/serverFiles'
import { allApps, choiceFor, EDITOR, isBuiltIn, remoteChoice, typeOf, useInstalledApps, useOpenWith, type Chosen } from '@/store/openWith'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { CompressDialog, ExtractDialog } from './ArchiveDialogs'
import { copyPaths } from './copyPath'
import { CopyDialog } from './CopyDialog'
import { ConflictDialog, DeleteDialog, HiddenItemsDialog, NameDialog } from './FileDialogs'
import { baseName, isFolder, joinPath, placeKind, placeOf } from './fileInfo'
import { FilePane } from './FilePane'
import { ImageDialog, TextFileDialog } from './FileViewer'
import { ChooseAppDialog, DefaultAppsDialog } from './OpenWithDialogs'
import { isPathCommand, openCommand, type Command } from './paneActions'
import { PermissionsDialog } from './PermissionsDialog'
import { TransferList } from './TransferList'
import { EditingList } from './EditingList'
import { ConfirmDialog } from '../parts'
import { useServerEdits } from '@/store/serverEdits'
import { protectedName } from '@/store/protectedServers'

type Shown = { command: Command; side: Side; entries: FileEntry[] }
type Conflict = { request: ServersTransferRequest; names: string[] }
type LocalSelection = { dir: string; names: string[] }

const track = (transfer: Parameters<ReturnType<typeof useServerFiles.getState>['applyTransfer']>[0]) => {
  const { transfers, applyTransfer } = useServerFiles.getState()
  // Its events may have been faster than the answer.
  if (!transfers.some((t) => t.id === transfer.id)) applyTransfer(transfer)
}

type PaneProps = { side: Side; onCommand: (side: Side, command: Command, entries: FileEntry[]) => void; onDropFrom: (from: Side) => void }
// A copy of the FTP / SFTP window, not one between two servers.
const usesFileLink = (r: ServersTransferRequest) => [r.fromId, r.toId].some((id) => placeKind(id).endsWith('ftp'))
const PAIR: [Side, Side] = ['left', 'right']

export function FilesView() {
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <FileWorkspace pair={PAIR}>{(props) => <FilePane {...props} />}</FileWorkspace>
    </div>
  )
}

// Two panels, what can be done in and between them, and the transfers below.
export function FileWorkspace({ pair, transfers = <TransferList />, children }: {
  pair: [Side, Side]
  transfers?: React.ReactNode
  children: (props: PaneProps) => React.ReactNode
}) {
  const [shown, setShown] = useState<Shown | null>(null)
  // A file that is only opened elsewhere after a question.
  const [large, setLarge] = useState<{ app: Chosen; file: string; linkId: string } | null>(null)
  const [conflicts, setConflicts] = useState<Conflict[]>([])
  const [folders, setFolders] = useState<ServersTransferRequest[]>([])
  const servers = useServersStore((s) => s.servers)

  const start = useCallback(async (request: ServersTransferRequest) => {
    try {
      const names = request.onConflict ? [] : await api.checkServerTransfer(request)
      if (names.length > 0) setConflicts((all) => [...all, { request, names }])
      else track(await api.startServerTransfer(request))
    } catch (e) {
      toast.error('The transfer did not start', { description: String(e) })
    }
  }, [])

  // The FTP / SFTP window can hide files, so it says what comes along in a folder.
  const begin = useCallback((request: ServersTransferRequest, withFolders: boolean) => {
    if (withFolders && usesFileLink(request)) setFolders((all) => [...all, request])
    else void start(request)
  }, [start])

  const upload = useCallback(
    (side: Side, picked: LocalSelection[], withFolders: boolean) => {
      const { serverId, path, loaded } = useServerFiles.getState().panes[side]
      if (!serverId || !loaded) return
      for (const { dir, names } of picked) {
        begin({ fromId: '', fromDir: dir, names, toId: serverId, toDir: path, onConflict: '' }, withFolders)
      }
    },
    [begin],
  )

  const copy = (from: Side) => {
    const { [from]: source, [otherSide(from)]: target } = useServerFiles.getState().panes
    if (source.serverId === null || target.serverId === null || !target.loaded || source.selected.length === 0) return
    begin(
      {
        fromId: source.serverId, fromDir: source.path, names: source.selected,
        toId: target.serverId, toDir: target.path, onConflict: '',
      },
      source.entries.some((e) => isFolder(e) && source.selected.includes(e.name)),
    )
  }

  useEffect(
    () =>
      EventsOn('servers:files-dropped', (element: string, picked: LocalSelection[]) => {
        const side = pair.find((s) => element === `server-files-${s}`)
        if (side && !useUIStore.getState().globalReadOnly) upload(side, picked, true)
      }),
    [upload, pair],
  )

  // The file itself on this computer, and a copy of one on a server.
  const openIn = async (app: Chosen, linkId: string, file: string, anySize = false) => {
    if (linkId === '') return api.openLocalFile(app.id, file)
    const loading = toast.loading(`Opening ${baseName(file)} in ${app.name}…`)
    try {
      useServerEdits.getState().apply(await api.openServerFileWith(linkId, file, app.id, app.name, anySize))
    } catch (e) {
      if (!String(e).includes('larger than 20 MB')) throw e
      setLarge({ app, file, linkId })
    } finally {
      toast.dismiss(loading)
    }
  }

  // A double click: the default application, and without one on a server what
  // Nemesis has itself.
  const openFile = async (side: Side, entries: FileEntry[]) => {
    const { serverId, path } = useServerFiles.getState().panes[side]
    const { name } = entries[0]
    const { defaults, added } = useOpenWith.getState()
    const type = typeOf(name)
    if (serverId === '' || Object.hasOwn(defaults, type)) await useInstalledApps.getState().load()
    const { apps: found, systemDefaults } = useInstalledApps.getState()
    const apps = allApps(found, added)
    const { app, missing } = serverId === '' ? choiceFor(type, apps, systemDefaults, defaults) : remoteChoice(type, apps, defaults)
    if (missing) toast.warning(`${missing} is not installed any more`, { description: app ? `${name} opens with ${app.name} instead.` : undefined })
    if (!app) setShown({ command: serverId === '' ? 'chooseApp' : openCommand(entries[0]), side, entries })
    else if (isBuiltIn(app.id)) setShown({ command: app.id === EDITOR.id ? 'edit' : 'view', side, entries })
    else await openIn(app, serverId ?? '', joinPath(path, name))
  }

  const onCommand = async (side: Side, command: Command, entries: FileEntry[]) => {
    const { panes, go, refresh } = useServerFiles.getState()
    const pane = panes[side]
    try {
      if (command === 'open') await go(side, joinPath(pane.path, entries[0].name))
      else if (command === 'openFile') await openFile(side, entries)
      else if (command.startsWith('with:')) {
        const id = command.slice('with:'.length)
        const app = allApps(useInstalledApps.getState().apps, useOpenWith.getState().added).find((a) => a.id === id)
        await openIn({ id, name: app?.name ?? 'the application' }, pane.serverId ?? '', joinPath(pane.path, entries[0].name))
      }
      else if (command === 'refresh') await refresh(side)
      else if (command === 'copy') copy(side)
      else if (isPathCommand(command)) await copyPaths(command, pane.path, pane.home, entries.map((e) => e.name))
      else if (command === 'uploadFiles' || command === 'uploadFolders') upload(side, await api.pickUploads(command === 'uploadFolders'), command === 'uploadFolders')
      else if (command === 'download') {
        const toDir = await api.pickDownloadFolder()
        if (toDir && pane.serverId) {
          await start({ fromId: pane.serverId, fromDir: pane.path, names: entries.map((e) => e.name), toId: '', toDir, onConflict: '' })
        }
      } else setShown({ command, side, entries })
    } catch (e) {
      toast.error(String(e))
    }
  }

  const conflict = conflicts[0]
  const folder = folders[0]
  const nextFolder = () => setFolders((all) => all.slice(1))
  return (
    <>
      <Panels pair={pair}>
        {(side) => children({ side, onCommand: (...args) => void onCommand(...args), onDropFrom: copy })}
      </Panels>
      {pair !== PAIR && <EditingList />}
      {transfers}
      {shown?.command === 'copyTo' && <CopyDialog side={shown.side} entries={shown.entries} onStart={start} onClose={() => setShown(null)} />}
      {shown && shown.command !== 'copyTo' && <CommandDialog key={`${shown.command}-${shown.side}`} {...shown} openIn={openIn} onClose={() => setShown(null)} />}
      {large && (
        <ConfirmDialog
          title={`Open ${baseName(large.file)}?`}
          action="Open"
          onConfirm={() => void openIn(large.app, large.linkId, large.file, true).catch((e) => toast.error(String(e)))}
          onClose={() => setLarge(null)}
        >
          It is larger than 20 MB. It is copied to this computer first, and uploaded whole every time you save it.
        </ConfirmDialog>
      )}
      {folder && !conflict && (
        <HiddenItemsDialog
          key={JSON.stringify(folder)}
          request={folder}
          onStart={() => {
            nextFolder()
            void start(folder)
          }}
          onClose={nextFolder}
        />
      )}
      {conflict && (
        <ConflictDialog
          {...conflict}
          protectedAs={protectedName(servers, conflict.request.toId)}
          canRename={usesFileLink(conflict.request)}
          where={conflict.request.toId ? (placeOf(servers, conflict.request.toId)?.name ?? '') : 'this computer'}
          onAnswer={(onConflict) => {
            setConflicts((all) => all.slice(1))
            void start({ ...conflict.request, onConflict })
          }}
          onClose={() => setConflicts((all) => all.slice(1))}
        />
      )}
    </>
  )
}

type OpenIn = (app: Chosen, linkId: string, file: string) => Promise<void>

function CommandDialog({ command, side, entries, openIn, onClose }: Shown & { openIn: OpenIn; onClose: () => void }) {
  // The folder the dialog was opened for, wherever the panel goes meanwhile.
  const [{ serverId, path, home, entries: all }] = useState(() => useServerFiles.getState().panes[side])
  const servers = useServersStore((s) => s.servers)
  const server = placeOf(servers, serverId)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const [builtIn, setBuiltIn] = useState<'edit' | 'view' | null>(null)
  const refresh = () => void useServerFiles.getState().refresh(side)
  if (!server) return null
  const where = server.id ? server.name : 'this computer'
  const shownAs = builtIn ?? command
  // One of the two built in ones takes the place of the dialog.
  const openChosen = async (app: Chosen) => {
    if (!isBuiltIn(app.id)) return openIn(app, server.id, joinPath(path, entries[0].name))
    setBuiltIn(app.id === EDITOR.id ? 'edit' : 'view')
    return false
  }
  const taken = all.map((e) => e.name)
  const common = { dir: path, onClose }
  switch (shownAs) {
    case 'newFolder':
      return <NameDialog {...common} title="New folder" action="Create" taken={taken} onSubmit={(name) => api.createServerFolder(server.id, path, name).then(refresh)} />
    case 'newFile':
      return <NameDialog {...common} title="New file" action="Create" taken={taken} onSubmit={(name) => api.createServerFile(server.id, path, name).then(refresh)} />
    case 'rename':
      return (
        <NameDialog
          {...common}
          title={`Rename ${entries[0].name}`}
          action="Rename"
          initial={entries[0].name}
          taken={taken}
          onSubmit={(name) => api.renameServerFile(server.id, path, entries[0].name, name).then(refresh)}
        />
      )
    case 'delete':
      return (
        <DeleteDialog
          {...common}
          server={server}
          entries={entries}
          onSubmit={() => api.deleteServerFiles(server.id, path, entries.map((e) => e.name)).then(track)}
        />
      )
    case 'permissions':
      return (
        <PermissionsDialog
          {...common}
          server={server}
          entries={entries}
          onDone={refresh}
        />
      )
    case 'compress':
      return <CompressDialog {...common} home={home} serverId={server.id} where={where} all={all} entries={entries} onStarted={track} />
    case 'extract':
      return <ExtractDialog {...common} home={home} serverId={server.id} where={where} all={all} entry={entries[0]} onStarted={track} />
    case 'manageApps':
      return <DefaultAppsDialog onClose={onClose} />
    case 'setDefault':
      return <ChooseAppDialog type={typeOf(entries[0].name)} onClose={onClose} />
    case 'chooseApp':
      return <ChooseAppDialog type={typeOf(entries[0].name)} onOpen={openChosen} onClose={onClose} />
    case 'image':
      return <ImageDialog {...common} server={server} name={entries[0].name} />
    default:
      return <TextFileDialog {...common} server={server} name={entries[0].name} readOnly={readOnly || shownAs === 'view'} onSaved={refresh} />
  }
}

function Panels({ pair, children }: { pair: [Side, Side]; children: (side: Side) => React.ReactNode }) {
  const ratio = useServerFiles((s) => s.ratio)
  const setRatio = useServerFiles((s) => s.setRatio)
  const boxRef = useRef<HTMLDivElement>(null)
  const move = (x: number) => {
    const box = boxRef.current?.getBoundingClientRect()
    if (box && box.width > 0) setRatio((x - box.left) / box.width)
  }
  return (
    <div ref={boxRef} className="flex min-h-0 flex-1">
      <div className="min-w-0" style={{ width: `${ratio * 100}%` }}>{children(pair[0])}</div>
      <div
        role="separator"
        tabIndex={0}
        aria-label="Resize panels"
        aria-orientation="vertical"
        aria-valuenow={Math.round(ratio * 100)}
        title="Drag to resize. Double-click for equal widths."
        onDoubleClick={() => setRatio(0.5)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setRatio(ratio - 0.02)
          if (e.key === 'ArrowRight') setRatio(ratio + 0.02)
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && move(e.clientX)}
        className="relative w-px shrink-0 cursor-ew-resize touch-none bg-border outline-none select-none after:absolute after:inset-y-0 after:-left-1 after:z-20 after:w-2 after:transition-colors hover:after:bg-primary/40 focus-visible:after:bg-primary/40"
      />
      <div className="min-w-0 flex-1">{children(pair[1])}</div>
    </div>
  )
}
