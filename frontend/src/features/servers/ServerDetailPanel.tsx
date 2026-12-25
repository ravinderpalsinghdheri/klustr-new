import { useEffect, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Pencil, RefreshCcw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { DrainNodeButton } from '@/features/nodes/DrainNodeButton'
import { api, type NodeDetail } from '@/lib/api'
import { onKubeChange } from '@/lib/events'
import { useActiveContexts, useUIStore } from '@/store/ui'
import { INSTALL_TITLE, useServersStore, type Server, type ServerStatus } from '@/store/servers'
import { DISK_WARN, formatBytes, formatUptime, isReachable, MEMORY_WARN, CPU_WARN, updateCount } from './health'
import { ConfirmDialog, HealthLabel } from './parts'
import { LogsDialog } from './LogsDialog'
import { PowerDialog } from './PowerDialog'
import { SERVICE_STATE } from './serviceState'

type OpenDialog = 'logs' | 'reboot' | 'shutdown' | 'updates' | 'remove' | null

export function ServerDetailPanel({ server, onEdit }: { server: Server; onEdit: () => void }) {
  const status = useServersStore((s) => s.status[server.id])
  const updates = useServersStore((s) => s.updates[server.id])
  const installing = useServersStore((s) =>
    s.tasks.some((t) => t.serverId === server.id && t.title === INSTALL_TITLE && t.state === 'running'),
  )
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const { select, check, load, openSession, setView } = useServersStore.getState()
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const [checking, setChecking] = useState(false)
  const online = isReachable(status)
  const count = updateCount(updates)

  const install = () => {
    api
      .installServerUpdates(server.id)
      .then((task) => {
        useServersStore.getState().applyTask(task)
        setView('updates')
      })
      .catch((e) => toast.error('Updates were not started', { description: String(e) }))
  }
  const remove = () => {
    api
      .removeServer(server.id)
      .then(load)
      .catch((e) => toast.error(`Could not remove ${server.name}`, { description: String(e) }))
  }

  return (
    <aside
      aria-label={server.name}
      className="flex w-80 max-w-full shrink-0 flex-col border-l border-border bg-card @max-3xl:absolute @max-3xl:inset-y-0 @max-3xl:right-0 @max-3xl:z-20 @max-3xl:shadow-xl"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold" title={server.name}>
              {server.name}
            </h2>
            <p className="mt-0.5 text-xs">
              <HealthLabel status={status} detailed />
            </p>
          </div>
          <Button size="icon-xs" variant="ghost" aria-label="Edit server" title="Edit server" onClick={onEdit}>
            <Pencil />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Check again"
            title="Check again"
            disabled={checking}
            onClick={() => {
              setChecking(true)
              void check(server.id, true).finally(() => setChecking(false))
            }}
          >
            <RefreshCcw className={checking ? 'animate-spin' : ''} />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="Close" title="Close" onClick={() => select(null)}>
            <X />
          </Button>
        </div>

        <ConnectionHelp server={server} status={status} />

        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            size="sm"
            disabled={!online || readOnly}
            title={readOnly ? 'Off in read-only mode: a shell can change anything' : undefined}
            onClick={() => openSession(server.id)}
          >
            Open SSH
          </Button>
          <Button size="sm" variant="outline" disabled={!online} onClick={() => setDialog('logs')}>
            View logs
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!online || readOnly || count === 0 || installing || status?.platform !== 'linux'}
            title={status?.platform === 'windows' ? 'Windows does not allow installing updates over SSH' : undefined}
            onClick={() => setDialog('updates')}
          >
            {installing ? 'Installing…' : 'Install updates'}
          </Button>
          <NodeDrain server={server} />
        </div>

        {status?.state === 'online' && (
          <>
            <div className="mt-4 space-y-3">
              <Meter label="CPU" percent={status.cpuPercent} warnAt={CPU_WARN} note={status.cpus > 0 ? `${status.cpus} cores` : ''} />
              <Meter
                label="Memory"
                percent={status.memPercent}
                warnAt={MEMORY_WARN}
                note={status.memTotalBytes > 0 ? `${formatBytes(status.memUsedBytes)} of ${formatBytes(status.memTotalBytes)}` : ''}
              />
              {status.disks.map((disk, i) => (
                <Meter
                  key={`${disk.mount}-${i}`}
                  label={status.disks.length === 1 ? 'Disk' : `Disk ${disk.mount}`}
                  percent={disk.percent}
                  warnAt={DISK_WARN}
                  note={`${formatBytes(disk.usedBytes)} of ${formatBytes(disk.totalBytes)}`}
                />
              ))}
            </div>
            <Group title="System">
              <Line label="OS">{status.os || '—'}</Line>
              <Line label="Kernel">{status.kernel || '—'}</Line>
              <Line label="Uptime">{formatUptime(status.uptimeSeconds)}</Line>
              <Line label="Updates">
                {updates?.data
                  ? updates.data.manager
                    ? count === 0
                      ? 'Current'
                      : `${count} waiting`
                    : 'Unknown'
                  : updates?.error
                    ? 'Unknown'
                    : 'Checking…'}
              </Line>
              {updates?.data?.rebootRequired && (
                <Line label="Reboot">
                  <span className="text-amber-600 dark:text-amber-400">Needed</span>
                </Line>
              )}
              <NodeLine server={server} />
            </Group>
            <ServicesGroup status={status} onShowAll={() => setView('services')} />
          </>
        )}
        <Group title="Connection">
          <Line label="Address">
            <span className="allow-select font-mono text-xs">
              {server.user}@{server.host}
              {server.port === 22 ? '' : `:${server.port}`}
            </span>
          </Line>
          {server.group && <Line label="Group">{server.group}</Line>}
          {server.role && <Line label="Role">{server.role}</Line>}
          {server.tags.length > 0 && <Line label="Tags">{server.tags.join(', ')}</Line>}
        </Group>
      </div>
      <div className="shrink-0 border-t border-border p-4">
        <p className="mb-2 text-xs text-muted-foreground">Asks you to type the server name first</p>
        <div className="grid grid-cols-2 gap-2">
          {(['reboot', 'shutdown'] as const).map((id) => (
            <Button
              key={id}
              size="sm"
              variant="outline"
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={!online || readOnly}
              onClick={() => setDialog(id)}
            >
              {id === 'reboot' ? 'Reboot' : 'Shut down'}
            </Button>
          ))}
        </div>
        <Button size="xs" variant="ghost" className="mt-2 text-muted-foreground" onClick={() => setDialog('remove')}>
          <Trash2 />
          Remove from the list
        </Button>
      </div>

      {dialog === 'logs' && <LogsDialog server={server} onClose={() => setDialog(null)} />}
      {(dialog === 'reboot' || dialog === 'shutdown') && (
        <PowerDialog server={server} restart={dialog === 'reboot'} onClose={() => setDialog(null)} />
      )}
      {dialog === 'updates' && (
        <ConfirmDialog
          title={`Install ${count} update${count === 1 ? '' : 's'} on ${server.name}?`}
          action="Install"
          onConfirm={install}
          onClose={() => setDialog(null)}
        >
          Services that are updated may restart. The server is not rebooted.
        </ConfirmDialog>
      )}
      {dialog === 'remove' && (
        <ConfirmDialog
          title={`Remove ${server.name} from the list?`}
          action="Remove"
          destructive
          onConfirm={remove}
          onClose={() => setDialog(null)}
        >
          The server itself is not changed. Its open SSH sessions close.
        </ConfirmDialog>
      )}
    </aside>
  )
}

// What the user has to do before the server can be reached, if anything.
function ConnectionHelp({ server, status }: { server: Server; status: ServerStatus | undefined }) {
  const [secret, setSecret] = useState('')
  const { check } = useServersStore.getState()
  const signIn = useMutation({
    mutationFn: async () => {
      await api.setServerSecret(server.id, secret)
      await check(server.id, true)
    },
    onSettled: () => setSecret(''),
  })
  const trust = useMutation({
    mutationFn: async () => {
      if (status?.state === 'hostkey-changed') await api.forgetServerHostKey(server.id)
      else await api.trustServerHostKey(server.id, status?.hostKey.fingerprint ?? '')
      await check(server.id, true)
    },
  })
  if (!status || (status.state === 'online' && !status.problem)) return null
  const error = signIn.error ?? trust.error

  if (status.state === 'hostkey' || status.state === 'hostkey-changed') {
    const changed = status.state === 'hostkey-changed'
    return (
      <Notice>
        <p>
          {changed
            ? 'Do not continue unless you know why the key changed, for example after a reinstall.'
            : 'Compare this fingerprint with the one shown on the server.'}
        </p>
        <p className="allow-select font-mono break-all">
          {status.hostKey.type}
          <br />
          {status.hostKey.fingerprint}
        </p>
        <Button size="sm" variant={changed ? 'destructive' : 'default'} disabled={trust.isPending} onClick={() => trust.mutate()}>
          {trust.isPending && <Spinner />}
          {changed ? 'Forget the old key' : 'Trust and connect'}
        </Button>
        {error && <ErrorBox message={String(error)} />}
      </Notice>
    )
  }
  if (status.needs) {
    return (
      <Notice>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (secret) signIn.mutate()
          }}
        >
          <Input
            type="password"
            aria-label={status.needs === 'password' ? 'Password' : 'Key passphrase'}
            placeholder={status.needs === 'password' ? 'Password' : 'Key passphrase'}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="off"
            disabled={signIn.isPending}
          />
          <Button type="submit" disabled={!secret || signIn.isPending}>
            {signIn.isPending && <Spinner />}
            Connect
          </Button>
        </form>
        <p className="text-muted-foreground">Kept in memory until you quit.</p>
        {error && <ErrorBox message={String(error)} />}
      </Notice>
    )
  }
  return null
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">{children}</div>
  )
}

function Meter({ label, percent, warnAt, note }: { label: string; percent: number; warnAt: number; note: string }) {
  return (
    <div title={note || undefined}>
      <div className="mb-1 flex justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="tabular-nums">{percent < 0 ? '–' : `${percent}%`}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.max(0, percent)}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full ${percent >= warnAt ? 'bg-amber-500' : 'bg-primary'}`}
          style={{ width: `${Math.max(0, percent)}%` }}
        />
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 space-y-2 border-t border-border pt-4 text-xs">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right break-words">{children}</span>
    </div>
  )
}

function ServicesGroup({ status, onShowAll }: { status: ServerStatus; onShowAll: () => void }) {
  const named = status.services.filter((s) => !status.failed.includes(s.name))
  return (
    <Group title="Services">
      {status.failed.map((name) => (
        <Line key={name} label={name}>
          <span className={SERVICE_STATE.failed.className}>{SERVICE_STATE.failed.label}</span>
        </Line>
      ))}
      {named.map((s) => (
        <Line key={s.name} label={s.name}>
          <span className={SERVICE_STATE[s.state]?.className}>{SERVICE_STATE[s.state]?.label ?? s.state}</span>
        </Line>
      ))}
      <button type="button" onClick={onShowAll} className="text-primary underline-offset-4 hover:underline">
        All services
      </button>
    </Group>
  )
}

// A server imported from a cluster links back to its node, while that cluster
// is connected.
function useClusterNode(server: Server): { node: NodeDetail | null; connected: boolean } {
  const connected = useActiveContexts().includes(server.nodeContext)
  const [node, setNode] = useState<NodeDetail | null>(null)
  useEffect(() => {
    if (!connected) return
    let cancelled = false
    const read = () =>
      api
        .getNode(server.nodeContext, server.nodeName)
        .then((n) => !cancelled && setNode(n))
        .catch(() => {})
    const unsubscribe = onKubeChange('Node', (context) => {
      if (context === server.nodeContext) void read()
    })
    void read()
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [connected, server.nodeContext, server.nodeName])
  return { node: connected ? node : null, connected }
}

function NodeLine({ server }: { server: Server }) {
  const { node, connected } = useClusterNode(server)
  if (!server.nodeName) return null
  return (
    <Line label="Cluster node">
      {connected ? (
        <button
          type="button"
          className="text-primary underline underline-offset-4"
          onClick={() => {
            const ui = useUIStore.getState()
            ui.setWorkspace('cluster')
            ui.openResourceInView('nodes', { kind: 'Node', namespace: '', name: server.nodeName, context: server.nodeContext })
          }}
        >
          {node?.status ?? server.nodeName}
        </button>
      ) : (
        <span className="text-muted-foreground" title={`Connect to ${server.nodeContext} to see it`}>
          Cluster not connected
        </span>
      )}
    </Line>
  )
}

function NodeDrain({ server }: { server: Server }) {
  const connected = useActiveContexts().includes(server.nodeContext)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  if (!server.nodeName || !connected || readOnly) return null
  return (
    <div className="[&>button]:h-7 [&>button]:w-full [&>button]:text-[0.8rem]">
      <DrainNodeButton
        contextName={server.nodeContext}
        resource={{ kind: 'Node', namespace: '', name: server.nodeName, context: server.nodeContext }}
      />
    </div>
  )
}
