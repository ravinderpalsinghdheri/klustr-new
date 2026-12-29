import { useEffect, useRef, useState } from 'react'
import { History, Plug, RefreshCcw, Shield, ShieldCheck, TriangleAlert, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { EditsHost, LeaveEditsDialog } from '@/features/servers/files/EditDialogs'
import { TransferPane } from '@/features/servers/files/FilePane'
import { FileWorkspace } from '@/features/servers/files/FilesView'
import { plural } from '@/features/servers/files/fileInfo'
import { LinkHistoryDialog } from '@/features/servers/files/LinkDiagnostics'
import { NOTICES } from '@/features/servers/files/linkFailure'
import { linkId, type FileLogin } from '@/features/servers/files/linkLogin'
import { ConnectForm } from '@/features/servers/files/ServerTransferView'
import { announceTransfer } from '@/features/servers/files/transferText'
import { HEALTH_TEXT } from '@/features/servers/health'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { ConfirmDialog } from '@/features/servers/parts'
import { api } from '@/lib/api'
import { isOverlayOpen } from '@/lib/dom'
import { EventsOn } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { setProtected, useIsProtected } from '@/store/protectedServers'
import { pendingOf } from '@/store/serverEdits'
import { isActive, useServerFiles, type FileLink, type Side, type Transfer } from '@/store/serverFiles'
import { serverById, useServersStore, type Server } from '@/store/servers'
import { centerStatus } from './status'
import { CENTER, sftpLogin, showWanted, startCenter, useCenterStore, type CenterSide } from './store'
import { TransferQueue } from './TransferQueue'

const LOCAL = 'local'

export function CenterApp() {
  const [ready, setReady] = useState(false)
  const [closing, setClosing] = useState<{ transfers: number; edits: number } | null>(null)
  const loadError = useServersStore((s) => s.loadError)

  useEffect(() => {
    let left = false
    let stop = () => {}
    const files = useServerFiles.getState()
    const stops = [
      EventsOn('servers:transfer', (transfer: Transfer) => {
        files.applyTransfer(transfer)
        announceTransfer(transfer)
      }),
      EventsOn('servers:files-link', (link: FileLink) => files.applyLink(link)),
      EventsOn('transfers:confirm-close', setClosing),
    ]
    void useServersStore.getState().load().then(async () => {
      if (left) return
      stop = await startCenter()
      if (left) return stop()
      setReady(true)
      stops.push(EventsOn('transfers:show-server', () => void showWanted().catch(console.error)))
      void showWanted().catch(console.error)
      files.setTransfers(await api.listServerTransfers().catch(() => []))
    })
    // Servers are added and renamed in the main window.
    const reload = () => void useServersStore.getState().load()
    window.addEventListener('focus', reload)
    return () => {
      left = true
      stop()
      stops.forEach((s) => s())
      window.removeEventListener('focus', reload)
    }
  }, [])

  const activeRef = useRef<Side>('first')
  const activate = (e: { target: EventTarget }) => {
    const side = (e.target as HTMLElement).closest<HTMLElement>('[data-side]')?.dataset.side
    if (side) activeRef.current = side as Side
  }
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'h' || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isOverlayOpen()) return
      e.preventDefault()
      if (!e.repeat) useServerFiles.getState().toggleHidden(activeRef.current)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const leave = () => api.closeMainWindow()
  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen flex-col bg-background text-foreground" onPointerDownCapture={activate} onFocusCapture={activate}>
        {loadError && <p role="alert" className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">{loadError}</p>}
        {ready && (
          <main className="flex min-h-0 flex-1 flex-col">
            <FileWorkspace pair={CENTER} transfers={<TransferQueue />}>
              {(props) => <CenterSidePane {...props} side={props.side as CenterSide} />}
            </FileWorkspace>
          </main>
        )}
      </div>
      <EditsHost />
      {closing && closing.edits > 0 && (
        <LeaveEditsDialog
          action="Close"
          onLeave={async () => {
            if (closing.transfers === 0) await leave()
            else setClosing({ ...closing, edits: 0 })
          }}
          // It closes after leaving too, and then the question about transfers stays.
          onClose={() => setClosing((c) => (c?.edits === 0 ? c : null))}
        />
      )}
      {closing && closing.edits === 0 && (
        <ConfirmDialog title="Close this window?" action="Close window" destructive onConfirm={() => void leave()} onClose={() => setClosing(null)}>
          {`${plural(closing.transfers, 'transfer')} ${closing.transfers === 1 ? 'is' : 'are'} not finished and will be cancelled. Files that were already copied stay.`}
        </ConfirmDialog>
      )}
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}

type PaneProps = Omit<React.ComponentProps<typeof TransferPane>, 'side'> & { side: CenterSide }

function CenterSidePane({ side, ...props }: PaneProps) {
  const place = useCenterStore((s) => s.sides[side].place)
  const servers = useServersStore((s) => s.servers)
  const server = serverById(servers, place.slice(place.indexOf(':') + 1))
  const link = useServerFiles((s) => s.links[place])
  const connecting = useCenterStore((s) => s.connecting.includes(place)) || link?.state === 'connecting'
  const connected = !connecting && link?.state === 'connected'
  return (
    <TransferPane
      key={place}
      {...props}
      side={side}
      title={
        <>
          <OptionSelect
            label={side === 'first' ? 'Left place' : 'Right place'}
            size="sm"
            className="max-w-44 text-xs font-semibold"
            placeholder="Removed server"
            options={[{ id: LOCAL, label: 'This computer' }, ...servers.map((s) => ({ id: linkId(s.id, 'sftp'), label: s.name }))]}
            value={place || LOCAL}
            onChange={(id) => useCenterStore.getState().setPlace(side, id === LOCAL ? '' : id)}
          />
          {server && <Connection key={server.id} server={server} link={link} connecting={connecting} />}
        </>
      }
      closed={
        place === '' || connected ? undefined : server ? (
          <SignIn key={server.id} server={server} link={link} connecting={connecting} />
        ) : (
          <p className="m-auto p-6 text-sm text-muted-foreground">This server is no longer in the list. Choose another one.</p>
        )
      }
    />
  )
}

const connect = (server: Server, login: FileLogin, secret: string) =>
  useCenterStore.getState().connect(login, secret).catch((e) => toast.error(`Not connected to ${server.name}`, { description: String(e) }))

function SignIn({ server, link, connecting }: { server: Server; link: FileLink | undefined; connecting: boolean }) {
  const [login, setLogin] = useState(() => sftpLogin(server))
  return <ConnectForm server={server} login={login} link={link} connecting={connecting} sftpOnly onChange={setLogin} onConnect={(next, secret) => void connect(server, next, secret)} />
}

function Connection({ server, link, connecting }: { server: Server; link: FileLink | undefined; connecting: boolean }) {
  const id = linkId(server.id, 'sftp')
  const [history, setHistory] = useState(false)
  const [asking, setAsking] = useState(false)
  const guarded = useIsProtected(id)
  const { text, dot, tone } = centerStatus(link, connecting)
  const connected = !connecting && link?.state === 'connected'
  const disconnect = async () => {
    const files = useServerFiles.getState()
    const running = files.transfers.filter((t) => isActive(t) && [t.request.fromId, t.request.toId].includes(id)).length
    try {
      files.applyLink(await api.closeFileLink(id))
      if (running > 0) toast.info(`${plural(running, 'transfer')} stopped`, { description: `Connect ${server.name} again to resume or retry.`, position: 'bottom-center' })
    } catch (e) {
      toast.error(`The file connection to ${server.name} may still be open`, { description: String(e) })
    }
  }
  const again = () => void connect(server, sftpLogin(server), '')
  return (
    <>
      <span role="status" className={cn('inline-flex items-center gap-1.5 text-xs whitespace-nowrap', tone)} title={connected ? `${link.user}@${link.address}:${link.port}, SFTP` : undefined}>
        <span aria-hidden className={cn('size-2 rounded-full', dot, connecting && 'animate-pulse')} />
        {text}
      </span>
      {connected && NOTICES[link.notice] && (
        <span className={cn('inline-flex items-center gap-1 text-xs', HEALTH_TEXT.warning)}>
          <TriangleAlert className="size-3.5" aria-hidden />
          {NOTICES[link.notice]}
        </span>
      )}
      <div className="flex items-center gap-0.5">
        {connected || connecting ? (
          <>
            {connected && <Tool icon={RefreshCcw} label={`Reconnect ${server.name}`} onClick={again} />}
            <Tool
              icon={Unplug}
              label={`Disconnect ${server.name}`}
              hint="Ends the file connection of this window. Monitoring, shells and the other windows stay connected."
              className="text-destructive hover:text-destructive"
              onClick={() => (pendingOf(id).length > 0 ? setAsking(true) : void disconnect())}
            />
          </>
        ) : (
          <Tool icon={Plug} label={`Connect ${server.name}`} onClick={again} />
        )}
        <Tool
          icon={guarded ? ShieldCheck : Shield}
          label={guarded ? `${server.name} is protected` : `Protect ${server.name}`}
          hint={guarded ? 'Protected: replacing and deleting files here asks for the name of the server. Click to turn off.' : 'Protect this server: replacing and deleting files here asks for its name'}
          pressed={guarded}
          className={guarded ? 'text-primary hover:text-primary' : undefined}
          onClick={() => setProtected(id, !guarded)}
        />
        <Tool icon={History} label={`Connection history of ${server.name}`} onClick={() => setHistory(true)} />
      </div>
      {asking && <LeaveEditsDialog action="Disconnect" linkId={id} onLeave={disconnect} onClose={() => setAsking(false)} />}
      {history && <LinkHistoryDialog serverId={server.id} serverName={server.name} onClose={() => setHistory(false)} />}
    </>
  )
}

function Tool({ icon: Icon, label, hint, pressed, className, onClick }: {
  icon: typeof Plug
  label: string
  hint?: string
  pressed?: boolean
  className?: string
  onClick: () => void
}) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} aria-pressed={pressed} title={hint ?? label} className={className} onClick={onClick}>
      <Icon />
    </Button>
  )
}
