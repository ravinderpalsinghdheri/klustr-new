import { useEffect, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Download, FolderSync, History, Maximize2, Minimize2, Pencil, Power, RefreshCcw, RotateCw, ScrollText, SquareTerminal, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Copyable } from '@/features/_shared/Copyable'
import { Chips, Field, Section } from '@/features/_shared/DetailPrimitives'
import { UsageBar } from '@/features/_shared/UsageBar'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import { useFolderPlaces } from '@/store/folderPlaces'
import { useUIStore } from '@/store/ui'
import { INSTALL_TITLE, useServersStore, type Server, type ServerStatus, type UpdatesState } from '@/store/servers'
import { canOpenShell, formatBytes, formatReadTime, formatUptime, HEALTH_TEXT, isReachable, rebootNeeded, securityCount, shownReading, updateCount } from './health'
import { ConfirmDialog, HealthLabel } from './parts'
import { ConnectionButton } from './ConnectionButton'
import { DetailCards, LayoutControls } from './DetailCards'
import { HistorySection } from './HistorySection'
import { LogsDialog } from './LogsDialog'
import { PowerDialog } from './PowerDialog'
import { PUBLIC_IP_NOTE, usePublicIP } from './publicIP'
import { SERVICE_STATE } from './serviceState'
import { needsSignIn, NO_SIGN_IN } from './signIn'

type OpenDialog = 'logs' | 'reboot' | 'shutdown' | 'updates' | 'remove' | null

type Props = {
  server: Server
  expanded: boolean
  // Absent when there is no room for the list beside it.
  onToggleExpanded?: () => void
  onEdit: () => void
}

export function ServerDetailPanel({ server, expanded, onToggleExpanded, onEdit }: Props) {
  const status = useServersStore((s) => s.status[server.id])
  const updates = useServersStore((s) => s.updates[server.id])
  const installing = useServersStore((s) =>
    s.tasks.some((t) => t.serverId === server.id && t.title === INSTALL_TITLE && t.state === 'running'),
  )
  const lastRead = useServersStore((s) => s.lastRead[server.id])
  const lastGood = useServersStore((s) => s.lastGood[server.id])
  const { reading, stale } = shownReading(status, lastGood)
  const publicIP = usePublicIP((s) => s.value)
  const loadPublicIP = usePublicIP((s) => s.load)
  // Asked once, when a server's details first show; kept after that.
  useEffect(() => void loadPublicIP(), [loadPublicIP])
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const unmounted = useServersStore((s) => s.disks[server.id]?.gone) ?? []
  const { select, check, load, openFiles, openLogs, openSession, setView, dismissDisk } = useServersStore.getState()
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
      .then(() => {
        useFolderPlaces.getState().forget(server.id)
        return load()
      })
      .catch((e) => toast.error(`Could not remove ${server.name}`, { description: String(e) }))
  }

  const iconButton = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
    <Button size="icon" variant="ghost" className="size-6" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {icon}
    </Button>
  )

  const cards = {
    usage: reading && (
      <Section title="Usage">
        <div className={stale ? 'space-y-3 opacity-60' : 'space-y-3'}>
          {stale && <p className="text-xs">Stale. These figures were read {formatReadTime(lastRead)}.</p>}
          <Meter label="CPU" percent={reading.cpuPercent} detail={reading.cpus > 0 ? `${reading.cpus} cores` : ''} />
          <Meter
            label="Memory"
            percent={reading.memPercent}
            detail={reading.memTotalBytes > 0 ? `${formatBytes(reading.memUsedBytes)} of ${formatBytes(reading.memTotalBytes)}` : ''}
          />
          {reading.disks.map((disk) => (
            <Meter
              key={disk.mount}
              label={`Disk ${disk.mount}`}
              percent={disk.percent}
              note={[disk.device, disk.fsType].filter(Boolean).join(' · ')}
              problem={disk.problem}
              detail={`${formatBytes(disk.usedBytes)} used · ${formatBytes(disk.availBytes)} available · ${formatBytes(disk.totalBytes)} total`}
            />
          ))}
          {reading.load1 >= 0 && (
            <Field label="Load Average">
              <span title="Over 1, 5 and 15 minutes">{[reading.load1, reading.load5, reading.load15].map((n) => n.toFixed(2)).join(' · ')}</span>
            </Field>
          )}
          {reading.diskReadBps >= 0 && (
            <Field label="Disk Traffic">
              {formatBytes(reading.diskReadBps)}/s read · {formatBytes(reading.diskWriteBps)}/s written
            </Field>
          )}
          {unmounted.map(({ mount, since }) => (
            <div key={mount} className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 break-words">
                Disk {mount} is no longer mounted, since {formatReadTime(since)}.
              </span>
              {iconButton(`Dismiss the note about ${mount}`, <X className="size-3.5" />, () => dismissDisk(server.id, mount))}
            </div>
          ))}
        </div>
      </Section>
    ),
    history: <HistorySection serverId={server.id} />,
    system: status && <SystemSection status={status} updates={online ? updates : undefined} />,
    services: status?.state === 'online' && <ServicesSection status={status} onShowAll={() => setView('services')} />,
    connection: (
      <Section title="Connection">
        <Field label="Last Updated">{formatReadTime(lastRead)}</Field>
        <Field label="Remote User" mono>
          <span className="allow-select">{server.user}</span>
        </Field>
        <Field label="Remote Address" mono>
          <span className="allow-select">
            <Copyable value={server.host} title="Copy" />
          </span>
        </Field>
        <Field label="SSH Port" mono>
          <span className="allow-select">
            <Copyable value={String(server.port)} title="Copy" />
          </span>
        </Field>
        <Field label="Public IP Address" mono={!!publicIP?.ip}>
          <span title={publicIP?.ip ? `${PUBLIC_IP_NOTE} Found by ${publicIP.source}.` : publicIP?.error || PUBLIC_IP_NOTE}>
            {publicIP?.ip ? <Copyable value={publicIP.ip} title="Copy" /> : publicIP ? 'Not Available' : 'Checking…'}
          </span>
        </Field>
        <Field label="Local System (LAN) IP" mono={!!status?.lanIP}>
          <span title="This computer's own address on its Ethernet or Wi-Fi network">
            {status?.lanIP ? <Copyable value={status.lanIP} title="Copy" /> : 'Unknown'}
          </span>
        </Field>
        {server.role && <Field label="Role">{server.role}</Field>}
        {server.tags.length > 0 && (
          <Field label="Tags">
            <Chips items={Object.fromEntries(server.tags.map((tag) => [tag, '']))} />
          </Field>
        )}
      </Section>
    ),
  }

  return (
    <aside
      id="server-detail-panel"
      tabIndex={-1}
      aria-label={server.name}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background outline-none"
    >
      <header className="shrink-0 space-y-3 border-b border-border px-4 py-3">
        <div className="space-y-1">
          <div className="flex min-w-0 items-center gap-1">
            <div className="min-w-0 flex-1 truncate text-xs uppercase tracking-wide text-muted-foreground">Server</div>
            {iconButton('Edit server', <Pencil className="size-3.5" />, onEdit)}
            {iconButton(
              'Check again',
              <RefreshCcw className={checking ? 'size-3.5 animate-spin' : 'size-3.5'} />,
              () => {
                setChecking(true)
                void check(server.id, true).finally(() => setChecking(false))
              },
              checking,
            )}
            {onToggleExpanded &&
              iconButton(
                expanded ? 'Restore split view' : 'Expand server details',
                expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />,
                onToggleExpanded,
              )}
            {iconButton('Close', <X className="size-4" />, () => select(null))}
          </div>
          <h2 className="truncate text-sm font-semibold" title={server.name}>
            {server.name}
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
            <p className="min-w-0">
              <HealthLabel status={status} detailed />
            </p>
            <LayoutControls server={server} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={!canOpenShell(status) || readOnly}
            title={readOnly ? 'Off in read-only mode: a shell can change anything' : undefined}
            onClick={() => openSession(server.id)}
          >
            <SquareTerminal />
            Shell
          </Button>
          <Button size="xs" variant="outline" disabled={!online} onClick={() => setDialog('logs')}>
            <ScrollText />
            View logs
          </Button>
          <Button size="xs" variant="outline" title="Who connected to this server, when and for how long" onClick={() => openLogs(server.id)}>
            <History />
            Connection history
          </Button>
          <Button size="xs" variant="outline" title="Transfer files over a connection of its own" onClick={() => openFiles(server.id)}>
            <FolderSync />
            FTP / SFTP
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!online || readOnly || count === 0 || installing || status?.platform !== 'linux'}
            title={status?.platform === 'windows' ? 'Windows does not allow installing updates over SSH' : undefined}
            onClick={() => setDialog('updates')}
          >
            <Download />
            {installing ? 'Installing…' : 'Install updates'}
          </Button>
          <ConnectionButton server={server} />
          {(['reboot', 'shutdown'] as const).map((id) => (
            <Button
              key={id}
              size="xs"
              variant="outline"
              className="text-destructive hover:text-destructive"
              title="Asks you to type the server name first"
              disabled={!online || readOnly}
              onClick={() => setDialog(id)}
            >
              {id === 'reboot' ? <RotateCw /> : <Power />}
              {id === 'reboot' ? 'Reboot' : 'Shut down'}
            </Button>
          ))}
          <Button size="xs" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setDialog('remove')}>
            <Trash2 />
            Remove from the list
          </Button>
        </div>
      </header>
      <DetailCards serverId={server.id} cards={cards}>
        <ConnectionHelp server={server} status={status} onEdit={onEdit} />
      </DetailCards>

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
function ConnectionHelp({ server, status, onEdit }: { server: Server; status: ServerStatus | undefined; onEdit: () => void }) {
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
  if (needsSignIn(server)) {
    return (
      <Notice>
        <p className="font-medium">{NO_SIGN_IN}</p>
        <p>
          The SSH key of this server was removed.
          {status?.state === 'online' && ' The open connection goes on, but it cannot be made again until you choose how to sign in.'}
        </p>
        <Button size="sm" onClick={onEdit}>Choose sign-in</Button>
      </Notice>
    )
  }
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
    <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">{children}</div>
  )
}

type MeterProps = { label: string; percent: number; note?: string; detail?: string; problem?: string }

function Meter({ label, percent, note, detail, problem }: MeterProps) {
  return (
    <div title={note || undefined}>
      <div className="mb-1 flex justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="tabular-nums">{percent < 0 ? '–' : `${percent}%`}</span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, percent)}>
        <UsageBar percent={percent} />
      </div>
      {problem ? (
        <p className={`mt-1 text-[11px] ${HEALTH_TEXT.warning}`}>Cannot be read: {problem}</p>
      ) : (
        detail && <p className="mt-1 text-[11px] text-muted-foreground">{detail}</p>
      )}
    </div>
  )
}

// What could not be read is said to be so, never taken for up to date.
function SystemSection({ status, updates }: { status: ServerStatus; updates: UpdatesState | undefined }) {
  const failed = !isReachable(status) || !!updates?.error
  const data = failed ? null : updates?.data
  const unknown = failed || data ? (
    <span className="text-muted-foreground" title={updates?.error ?? (status.problem || undefined)}>
      Unable to check
    </span>
  ) : (
    'Checking…'
  )
  const security = data ? securityCount(data) : null
  // Those for security have a line of their own, so none is counted twice.
  const normal = data?.manager ? data.packages.length - (security ?? 0) : null
  const pending = (count: number | null, unit: string, urgent = false) =>
    count === null ? (
      unknown
    ) : count === 0 ? (
      <span className={HEALTH_TEXT.online}>Up to date</span>
    ) : (
      <span className={urgent ? HEALTH_TEXT.offline : HEALTH_TEXT.warning}>
        {`${count} ${unit}${count === 1 ? '' : 's'} Pending`}
      </span>
    )
  const reboot = data ? rebootNeeded(data) : null
  return (
    <Section title="System">
      <Field label="OS">{status.os || '—'}</Field>
      <Field label="Kernel">{status.kernel || '—'}</Field>
      <Field label="Uptime">{formatUptime(status.uptimeSeconds)}</Field>
      <Field label="System Updates">{pending(normal, 'Package')}</Field>
      <Field label="Security Updates">{pending(security, 'Security Update', true)}</Field>
      <Field label="Reboot">
        {reboot === null ? unknown : reboot ? <span className={HEALTH_TEXT.warning}>Needed</span> : 'Not needed'}
      </Field>
    </Section>
  )
}

function ServicesSection({ status, onShowAll }: { status: ServerStatus; onShowAll: () => void }) {
  const named = status.services.filter((s) => !status.failed.includes(s.name))
  return (
    <Section title="Services">
      {status.failed.map((name) => (
        <Field key={name} label={name}>
          <span className={SERVICE_STATE.failed.className}>{SERVICE_STATE.failed.label}</span>
        </Field>
      ))}
      {named.map((s) => (
        <Field key={s.name} label={s.name}>
          <span className={SERVICE_STATE[s.state]?.className}>{SERVICE_STATE[s.state]?.label ?? s.state}</span>
        </Field>
      ))}
      <button type="button" onClick={onShowAll} className="text-xs text-primary underline-offset-4 hover:underline">
        All services
      </button>
    </Section>
  )
}
