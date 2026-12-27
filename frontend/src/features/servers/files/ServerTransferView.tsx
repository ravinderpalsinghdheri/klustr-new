import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderSync, History, Plug, RefreshCcw, ShieldAlert, TriangleAlert, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { isOverlayOpen } from '@/lib/dom'
import { formatTimestamp } from '@/lib/time'
import { cn } from '@/lib/utils'
import { isActive, useServerFiles, type FileLink, type Side } from '@/store/serverFiles'
import { pendingOf } from '@/store/serverEdits'
import { serverById, useServersStore, type Server } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { HEALTH_DOT, HEALTH_TEXT } from '../health'
import { OptionSelect } from '../OptionSelect'
import { LabeledField } from '../parts'
import { TransferPane } from './FilePane'
import { LeaveEditsDialog } from './EditDialogs'
import { FileWorkspace } from './FilesView'
import { plural } from './fileInfo'
import { LinkDiagnostics, LinkHistoryDialog } from './LinkDiagnostics'
import { linkStatus, NOTICES } from './linkFailure'
import { linkId, PROTOCOLS, protocolName, savedLogin, saveLogin, standardLogin, type FileLogin } from './linkLogin'

const PAIR: [Side, Side] = ['local', 'remote']

const runningOn = (id: string) =>
  useServerFiles.getState().transfers.filter((t) => isActive(t) && (t.request.fromId === id || t.request.toId === id)).length

export function ServerTransferView({ serverId }: { serverId: string }) {
  const server = useServersStore((s) => serverById(s.servers, serverId))
  const { openFiles } = useServersStore.getState()
  useEffect(() => {
    if (!server) openFiles(null)
  }, [server, openFiles])
  return server ? <TransferWindow server={server} /> : null
}

function TransferWindow({ server }: { server: Server }) {
  const [login, setLogin] = useState(() => savedLogin(server))
  const [connecting, setConnecting] = useState(false)
  const [history, setHistory] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [asking, setAsking] = useState(false)
  const busyRef = useRef(false)
  const leavingRef = useRef(false)
  const id = linkId(server.id, login.protocol)
  const link = useServerFiles((s) => s.links[id])
  const busy = connecting || link?.state === 'connecting'
  const connected = !busy && link?.state === 'connected'

  const connect = useCallback(async (next: FileLogin, secret: string) => {
    // A second click before the first one shows.
    if (busyRef.current) return
    busyRef.current = true
    setLogin(next)
    setConnecting(true)
    const files = useServerFiles.getState()
    try {
      const opened = await api.openFileLink(next, secret)
      files.applyLink(opened)
      if (leavingRef.current) {
        // Disconnect came before the attempt was known to the backend.
        if (opened.state === 'connected') files.applyLink(await api.closeFileLink(opened.id))
        return
      }
      if (opened.state !== 'connected') return
      saveLogin(next, server)
      files.showLink(opened.id)
      void restoreFolder()
    } catch (e) {
      toast.error(`Not connected to ${server.name}`, { description: String(e) })
    } finally {
      busyRef.current = false
      setConnecting(false)
    }
  }, [server])

  // Opens with SFTP and what is saved; anything that needs an answer shows the form.
  useEffect(() => {
    let left = false
    const files = useServerFiles.getState()
    void files.refresh('local')
    void api.listFileLinks().catch(() => []).then((links) => {
      if (left) return
      links.forEach(files.applyLink)
      const first = savedLogin(server)
      const open = links.find((l) => l.serverId === server.id && l.state === 'connected')
      if (open) {
        const { protocol, host, port, user } = open
        setLogin({ ...first, protocol, host, port, user })
        files.showLink(open.id)
        void files.refresh('remote')
      } else if (first.protocol === 'sftp') void connect(first, '')
    })
    return () => {
      left = true
    }
    // Once per window; an edited server does not reconnect it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const windowRef = useRef<HTMLElement>(null)
  const activeRef = useRef<Side>('local')
  const activate = (e: { target: EventTarget }) => {
    const side = (e.target as HTMLElement).closest<HTMLElement>('[data-side]')?.dataset.side
    if (side) activeRef.current = side as Side
  }
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'h' || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (useUIStore.getState().workspace !== 'servers' || useServersStore.getState().view !== 'all' || isOverlayOpen()) return
      // Ctrl+H is Backspace in a terminal.
      if (e.target !== document.body && !windowRef.current?.contains(e.target as Node)) return
      e.preventDefault()
      if (e.repeat || (activeRef.current === 'remote' && !connected)) return
      useServerFiles.getState().toggleHidden(activeRef.current)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [connected])

  // Ends the connection, or the attempt to make one, and closes the window. It is
  // the only button that does, so it works without a connection too.
  const disconnect = async () => {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    const files = useServerFiles.getState()
    const running = runningOn(id)
    try {
      if (busy || connected) files.applyLink(await api.closeFileLink(id))
      if (running > 0) {
        toast.info(`${plural(running, 'transfer')} stopped`, { description: `Open FTP / SFTP on ${server.name} again to resume or retry.`, position: 'bottom-center' })
      }
    } catch (e) {
      // Without a link the attempt was not known yet, and connect ends it.
      if (link) toast.error(`The file connection to ${server.name} may still be open`, { description: String(e) })
    }
    files.endSession(id)
    const { filesFor, openFiles } = useServersStore.getState()
    if (filesFor === server.id) openFiles(null)
  }

  return (
    <section
      ref={windowRef}
      aria-label={`File transfer with ${server.name}`}
      onPointerDownCapture={activate}
      onFocusCapture={activate}
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 text-xs">
        <FolderSync className="size-4 shrink-0 text-primary" aria-hidden />
        <h1 className="truncate text-sm font-semibold">{server.name}</h1>
        <LinkState link={link} connecting={connecting} />
        {connected && (
          <>
            <span className="font-mono text-muted-foreground" title="Remote address">{link.address}:{link.port}</span>
            <span className="text-muted-foreground">{protocolName(link.protocol)} as <span className="font-mono">{link.user}</span></span>
            {link.protocol === 'ftp' && (
              <span className={cn('inline-flex items-center gap-1', HEALTH_TEXT.warning)}>
                <ShieldAlert className="size-3.5" aria-hidden />
                Not encrypted
              </span>
            )}
            {NOTICES[link.notice] && (
              <span className={cn('inline-flex items-center gap-1', HEALTH_TEXT.warning)}>
                <TriangleAlert className="size-3.5" aria-hidden />
                {NOTICES[link.notice]}
              </span>
            )}
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button size="icon-xs" variant="ghost" aria-label="Connection history" title="Connection history" onClick={() => setHistory(true)}>
            <History />
          </Button>
          {link && (
            <Button size="xs" variant="outline" disabled={busy || leaving} title="Makes a fresh file connection" onClick={() => void connect(login, '')}>
              <RefreshCcw className={busy ? 'animate-spin' : undefined} />
              Reconnect
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            className="text-destructive hover:text-destructive"
            title="Ends this file connection and closes the window. Monitoring and shells stay connected."
            disabled={leaving}
            onClick={() => (pendingOf(id).length > 0 ? setAsking(true) : void disconnect())}
          >
            <Unplug />
            Disconnect
          </Button>
        </div>
      </header>
      <FileWorkspace pair={PAIR}>
        {(props) => (
          <TransferPane
            {...props}
            closed={
              props.side === 'local' || connected ? undefined : (
                <ConnectForm key={login.protocol} server={server} login={login} link={link} connecting={busy} onChange={setLogin} onConnect={(...args) => void connect(...args)} />
              )
            }
          />
        )}
      </FileWorkspace>
      {asking && <LeaveEditsDialog action="Disconnect" linkId={id} onLeave={disconnect} onClose={() => setAsking(false)} />}
      {history && <LinkHistoryDialog serverId={server.id} serverName={server.name} onClose={() => setHistory(false)} />}
    </section>
  )
}

// Back to the folder that was open, or home when that can no longer be read.
async function restoreFolder() {
  const files = useServerFiles.getState()
  await files.refresh('remote')
  const { path, error, serverId } = useServerFiles.getState().panes.remote
  if (!error || !path || useServerFiles.getState().links[serverId ?? '']?.state !== 'connected') return
  await files.go('remote', '')
  if (!useServerFiles.getState().panes.remote.error) files.patch('remote', { error: `${error}. This is your home folder instead.` })
}

function LinkState({ link, connecting }: { link: FileLink | undefined; connecting: boolean }) {
  const { kind, text } = linkStatus(link, connecting)
  return (
    <span role="status" className={cn('inline-flex items-center gap-1.5', HEALTH_TEXT[kind])}>
      <span aria-hidden className={cn('size-2 rounded-full', HEALTH_DOT[kind], kind === 'warning' && 'animate-pulse')} />
      {text}
    </span>
  )
}

export function ConnectForm({
  server, login, link, connecting, sftpOnly, onChange, onConnect,
}: {
  server: Server
  login: FileLogin
  link: FileLink | undefined
  connecting: boolean
  sftpOnly?: boolean
  onChange: (login: FileLogin) => void
  onConnect: (login: FileLogin, secret: string) => void
}) {
  const [secret, setSecret] = useState('')
  const sftp = login.protocol === 'sftp'
  const set = (next: Partial<FileLogin>) => onChange({ ...login, ...next, ...(!('certificate' in next) && { certificate: '' }) })
  const submit = (next = login) => {
    if (connecting) return
    onConnect(next, secret)
    setSecret('')
  }
  const passphrase = link?.needs === 'passphrase'
  const wantsSecret = !sftp || !!link?.needs
  const trustHostKey = async () => {
    try {
      await api.trustFileLinkHostKey(link!.id, link!.hostKey.fingerprint)
      submit()
    } catch (e) {
      toast.error(String(e))
    }
  }

  return (
    <div className="flex flex-1 flex-col items-center overflow-y-auto p-6">
      <form
        className={cn('my-auto grid w-full gap-4 text-xs', link?.failure ? 'max-w-md' : 'max-w-sm')}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {link?.failure && !connecting && <LinkDiagnostics link={link} failure={link.failure} serverName={server.name} />}
        {!sftpOnly && <LabeledField label="Protocol">
          <OptionSelect
            label="Protocol"
            options={PROTOCOLS}
            value={login.protocol}
            disabled={connecting}
            onChange={(protocol) => onChange(standardLogin(server, protocol))}
          />
        </LabeledField>}
        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <LabeledField label="Host name or IP address">
            <Input value={login.host} disabled={sftp || connecting} spellCheck={false} autoComplete="off" onChange={(e) => set({ host: e.target.value })} />
          </LabeledField>
          <LabeledField label="Port">
            <Input
              inputMode="numeric"
              value={login.port || ''}
              disabled={connecting}
              onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, '').slice(0, 5)) })}
            />
          </LabeledField>
        </div>
        <LabeledField label="User" note={sftp ? "Signs in with this server's saved SSH settings." : undefined}>
          <Input value={login.user} disabled={sftp || connecting} spellCheck={false} autoComplete="off" onChange={(e) => set({ user: e.target.value })} />
        </LabeledField>
        {wantsSecret && (
          <LabeledField label={passphrase ? 'Key passphrase' : 'Password'} note="Kept in memory until you quit.">
            <Input type="password" value={secret} disabled={connecting} autoComplete="off" onChange={(e) => setSecret(e.target.value)} />
          </LabeledField>
        )}
        {login.protocol === 'ftp' && (
          <p className={HEALTH_TEXT.warning}>FTP sends the password and every file unencrypted. Use SFTP or FTPS where the server allows it.</p>
        )}
        {link?.problem && !link.failure && !connecting && <p role="alert" className="break-words text-destructive">{link.problem}</p>}
        {link?.state === 'hostkey' && !connecting && (
          <Confirm button="Trust and connect" onConfirm={() => void trustHostKey()} lines={[link.hostKey.type, link.hostKey.fingerprint]}>
            Compare this fingerprint with the one shown on the server.
          </Confirm>
        )}
        {link?.state === 'certificate' && !connecting && (
          <Confirm
            button="Trust and connect"
            onConfirm={() => submit({ ...login, certificate: link.certificate.fingerprint })}
            lines={[link.certificate.subject, `Valid until ${formatTimestamp(link.certificate.expires)}`, link.certificate.fingerprint]}
          >
            Trust it only if you know this is the server's own certificate.
          </Confirm>
        )}
        <Button type="submit" disabled={connecting || !login.port || !login.host.trim() || !login.user.trim()}>
          {connecting ? <Spinner /> : <Plug />}
          {connecting ? 'Connecting…' : 'Connect'}
        </Button>
      </form>
    </div>
  )
}

function Confirm({ children, lines, button, onConfirm }: { children: string; lines: string[]; button: string; onConfirm: () => void }) {
  return (
    <div className="grid gap-2 rounded-md border border-border bg-card/40 p-3">
      <p>{children}</p>
      <p className="allow-select font-mono break-all text-muted-foreground">
        {lines.map((line) => <span key={line} className="block">{line}</span>)}
      </p>
      <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={onConfirm}>{button}</Button>
    </div>
  )
}
