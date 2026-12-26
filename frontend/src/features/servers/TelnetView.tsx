import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Field } from '@/features/_shared/DetailPrimitives'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ClusterEndpoint } from '@/lib/api'
import { portKey, usePortChecks } from '@/store/portChecks'
import { useServersStore } from '@/store/servers'
import { Card, CheckDetails, DEFAULT_TIMEOUT, StatusCard, TimeoutSelect, type Target } from './connectivity'
import { OptionSelect } from './OptionSelect'
import { LabeledField } from './parts'
import { SegmentedSwitch } from './SegmentedSwitch'
import type { Column } from './ServersTable'

type Mode = 'cluster' | 'servers'

const MODES: { id: Mode; label: string }[] = [
  { id: 'cluster', label: 'Cluster' },
  { id: 'servers', label: 'Servers' },
]

export function TelnetView({ visible }: { visible: boolean }) {
  const [mode, setMode] = useState<Mode>('servers')
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-3 border-b border-border px-4 py-3">
        <div>
          <h1 className="text-base font-semibold">Telnet – Connectivity Check</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">Test TCP connectivity for Servers or Kubernetes Clusters.</p>
        </div>
        <div className="flex">
          <SegmentedSwitch label="Connectivity target" options={MODES} value={mode} onChange={setMode} />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {mode === 'servers' ? <ServersMode /> : <ClusterMode visible={visible} />}
      </div>
    </div>
  )
}

const mono = (value: string) => <span className="allow-select font-mono text-xs break-all">{value || '—'}</span>

type ServerTarget = Target & { name: string }
const SERVER_COLUMNS: Column<ServerTarget>[] = [
  { id: 'name', header: 'Server Name', sort: (t) => t.name, cell: (t) => <span className="font-medium">{t.name}</span> },
  { id: 'host', header: 'IP / Hostname', sort: (t) => t.host, cell: (t) => mono(t.host) },
]

function ServersMode() {
  const servers = useServersStore((s) => s.servers)
  const targets = useMemo<ServerTarget[]>(
    () => servers.map((s) => ({ id: s.id, name: s.name, host: s.host, port: s.port || 22 })),
    [servers],
  )
  return (
    <>
      <HostCheck />
      <StatusCard
        title="Servers – Connectivity Status"
        note="Reachable means the SSH port accepts TCP connections. It does not test the SSH sign-in."
        checkAll="Check All Servers"
        targets={targets}
        columns={SERVER_COLUMNS}
        checkedAtHeader="Checked At"
        onRefresh={() => useServersStore.getState().load()}
        empty="No servers yet. Add one under All servers."
      />
    </>
  )
}

function HostCheck() {
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [timeout, setTimeout] = useState(DEFAULT_TIMEOUT)
  const [checked, setChecked] = useState<{ host: string; port: number } | null>(null)
  const running = usePortChecks((s) => !!s.running[portKey(host, Number(port))])
  const validPort = Number(port) >= 1 && Number(port) <= 65535
  const ready = host.trim() !== '' && validPort && !running

  return (
    <Card title="Server Connectivity Check" note="Opens a TCP connection from this computer. It does not sign in or test the application behind the port.">
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready) return
          setChecked({ host, port: Number(port) })
          void usePortChecks.getState().run(host, Number(port), timeout)
        }}
      >
        <div className="max-w-md min-w-56 flex-1">
          <LabeledField label="IP address or host name *">
            <Input required autoComplete="off" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.10" />
          </LabeledField>
        </div>
        <div className="w-32">
          <LabeledField label="Port number *">
            <Input
              required
              autoComplete="off"
              inputMode="numeric"
              value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
              placeholder="22"
              aria-invalid={port !== '' && !validPort}
            />
          </LabeledField>
        </div>
        <TimeoutField value={timeout} onChange={setTimeout} />
        <Button type="submit" disabled={!ready}>
          {running && <Spinner />}
          Check Connectivity
        </Button>
      </form>
      {checked && <CheckDetails host={checked.host} port={checked.port} />}
    </Card>
  )
}

// No label element: a click on it would open the menu.
function TimeoutField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">Timeout</span>
      <TimeoutSelect label="Timeout" value={value} onChange={onChange} />
    </div>
  )
}

type ClusterTarget = Target & Pick<ClusterEndpoint, 'context' | 'cluster'>
const CLUSTER_COLUMNS: Column<ClusterTarget>[] = [
  { id: 'cluster', header: 'Cluster Name', sort: (t) => t.cluster, cell: (t) => <span className="font-medium">{t.cluster || '—'}</span> },
  { id: 'context', header: 'Context', sort: (t) => t.context, cell: (t) => <span className="break-all">{t.context}</span> },
  { id: 'host', header: 'API Endpoint', sort: (t) => t.host, cell: (t) => mono(t.host) },
]

function ClusterMode({ visible }: { visible: boolean }) {
  // Clusters are added and removed in the other workspace, so they are read
  // again on every return to this one.
  const list = useQuery({ queryKey: ['cluster-endpoints'], queryFn: () => api.listClusterEndpoints(), enabled: visible, staleTime: 0, retry: false })
  const targets = useMemo<ClusterTarget[]>(
    () =>
      (list.data ?? []).map((e) => ({
        ...e,
        id: e.context,
        note: e.proxy ? 'Uses a proxy, which this direct test skips.' : undefined,
      })),
    [list.data],
  )
  return (
    <>
      {list.error && <ErrorBox message={String(list.error)} />}
      <ClusterCheck targets={targets} />
      <StatusCard
        title="Clusters – Connectivity Status"
        note="Reachable means the API server's port accepts TCP connections. It does not test the Kubernetes credentials."
        checkAll="Check All Clusters"
        targets={targets}
        columns={CLUSTER_COLUMNS}
        checkedAtHeader="Last Checked"
        onRefresh={() => list.refetch()}
        empty={list.isPending ? 'Loading clusters…' : 'No clusters yet. Add one in the Cluster workspace.'}
      />
    </>
  )
}

function ClusterCheck({ targets }: { targets: ClusterTarget[] }) {
  const usable = targets.filter((t) => !t.problem)
  const [context, setContext] = useState('')
  const [timeout, setTimeout] = useState(DEFAULT_TIMEOUT)
  const [checked, setChecked] = useState<ClusterTarget | null>(null)
  const target = usable.find((t) => t.context === context) ?? usable[0]
  const running = usePortChecks((s) => !!target && !!s.running[portKey(target.host, target.port)])

  return (
    <Card title="Kubernetes API Connectivity Check" note="Opens a TCP connection from this computer to the API server. No credential is sent.">
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!target || running) return
          setChecked(target)
          void usePortChecks.getState().run(target.host, target.port, timeout)
        }}
      >
        <div className="flex max-w-md min-w-56 flex-1 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Cluster context</span>
          <OptionSelect
            label="Cluster context"
            className="w-full"
            options={usable.map((t) => ({ id: t.context, label: t.context }))}
            value={target?.context ?? ''}
            placeholder="No clusters"
            onChange={setContext}
            disabled={usable.length === 0}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">API endpoint</span>
          <span className="flex h-8 items-center">{mono(target ? `${target.host}:${target.port}` : '')}</span>
        </div>
        <TimeoutField value={timeout} onChange={setTimeout} />
        <Button type="submit" disabled={!target || running}>
          {running && <Spinner />}
          Check Connectivity
        </Button>
      </form>
      {checked && (
        <CheckDetails
          host={checked.host}
          port={checked.port}
          extra={
            <>
              <Field label="Cluster Name">{checked.cluster}</Field>
              <Field label="Context">{checked.context}</Field>
            </>
          }
        />
      )}
    </Card>
  )
}
