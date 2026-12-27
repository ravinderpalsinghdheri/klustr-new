import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, CircleMinus, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { CopyButton } from '@/features/_shared/Copyable'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { LabeledField } from '@/features/servers/parts'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useDatabasesStore } from '@/store/databases'
import { useServersStore } from '@/store/servers'
import { dbApi, type Check, type Instance, type TestResult } from './api'
import { ENGINES, engineLabel, TONE_TEXT, type HealthTone } from './format'
import { monitoringAccount } from './monitoringAccount'
import { readUri, URI_KIND, uriKind } from './mongoUri'
import { missing } from './steps'

const EMPTY: Instance = {
  id: '', name: '', engine: 'postgresql', uri: '', timeoutSeconds: 0, host: '', port: 5432, user: '', database: '', tls: 'off', environment: '', tags: [], cluster: '',
  route: 'direct', serverId: '', kubeContext: '', kubeNamespace: '', kubeService: '',
  hostSource: 'none', prometheusUrl: '', prometheusInstance: '', intervalSeconds: 15, paused: false, logPath: '',
  backupSource: 'none', backupPath: '', backupMaxAgeHours: 26,
}
const STEPS = ['Connection', 'Sign-in', 'Monitoring', 'Test'] as const
const MONO = 'font-mono text-xs md:text-xs'

const Labeled = ({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <span className="text-xs font-medium text-muted-foreground">{label}</span>
    {children}
    {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
  </div>
)

export function DatabaseDialog({ instance, onClose }: { instance: Instance | null; onClose: () => void }) {
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<Instance>(instance ?? EMPTY)
  const [password, setPassword] = useState('')
  const [result, setResult] = useState<TestResult | null>(null)
  const [interval, setIntervalText] = useState(String(form.intervalSeconds))
  const [port, setPort] = useState(String(form.port))
  const [timeout, setTimeoutText] = useState(form.timeoutSeconds ? String(form.timeoutSeconds) : '')
  const [mode, setMode] = useState<'uri' | 'host'>(instance && !instance.uri ? 'host' : 'uri')
  const [tags, setTags] = useState(form.tags.join(', '))
  const set = (change: Partial<Instance>) => {
    setForm((f) => ({ ...f, ...change }))
    setResult(null)
  }
  const mongo = form.engine === 'mongodb'
  const byUri = mongo && mode === 'uri' && form.route !== 'kubernetes'
  const uri = byUri ? readUri(form.uri) : null
  const takeAccount = () => {
    if (!uri || uri.rest === form.uri) return
    if (uri.password) setPassword(uri.password)
    set({ uri: uri.rest, user: uri.user || form.user })
  }
  const value: Instance = { ...form, uri: byUri ? form.uri : '', timeoutSeconds: mongo ? Number(timeout) : 0, port: Number(port), intervalSeconds: Number(interval), tags: tags.split(',') }
  // An empty field keeps the password a saved database has.
  const setSecret = !instance || password !== ''

  const test = useMutation({ mutationFn: () => dbApi.test(value, password, setSecret), onSuccess: setResult })
  const save = useMutation({
    mutationFn: async () => {
      const saved = await dbApi.save(value, password, setSecret)
      await useDatabasesStore.getState().load()
      return saved
    },
    onSuccess: onClose,
  })
  const busy = test.isPending || save.isPending
  const problem = [0, 1, 2].map((s) => missing(s, value, byUri))
  const last = step === STEPS.length - 1
  const complete = problem.every((p) => !p)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (last) save.mutate()
    else if (!problem[step]) go(step + 1)
  }
  const go = (to: number) => {
    takeAccount()
    setStep(to)
    if (to === STEPS.length - 1 && !result) test.mutate()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      {/* A click beside it would lose everything typed. */}
      <DialogContent className="sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>{instance ? `Edit ${instance.name}` : 'Add database'}</DialogTitle>
            <DialogDescription>Monitoring only reads. Nothing is installed or changed on the server.</DialogDescription>
          </DialogHeader>
          <ol className="flex gap-1" aria-label="Steps">
            {STEPS.map((label, i) => {
              const reachable = i <= step || problem.slice(0, i).every((p) => !p)
              return (
                <li key={label} className="flex-1">
                  <button
                    type="button"
                    disabled={!reachable || busy}
                    aria-current={i === step ? 'step' : undefined}
                    onClick={() => go(i)}
                    className={cn(
                      'w-full border-t-2 pt-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      i <= step ? 'border-primary' : 'border-border text-muted-foreground',
                      i === step && 'font-medium',
                    )}
                  >
                    {i + 1}. {label}
                  </button>
                </li>
              )
            })}
          </ol>
          <div className="-mx-4 flex max-h-[60vh] min-h-72 min-w-0 flex-col gap-3 overflow-y-auto px-4 py-1">
            {step === 0 && (
              <>
                <Labeled label="Database engine">
                  <OptionSelect
                    label="Database engine"
                    options={ENGINES.map(({ id, label }) => ({ id, label }))}
                    value={form.engine}
                    onChange={(engine) => {
                      const usual = (id: string) => String(ENGINES.find((e) => e.id === id)!.port)
                      if (port === usual(form.engine)) setPort(usual(engine))
                      set({ engine })
                    }}
                  />
                </Labeled>
                {mongo && form.route !== 'kubernetes' && (
                  <SegmentedSwitch
                    label="How to name it"
                    options={[
                      { id: 'uri', label: 'Connection URI' },
                      { id: 'host', label: 'Host and port' },
                    ]}
                    value={mode}
                    onChange={(m) => { setMode(m); setResult(null) }}
                  />
                )}
                <Labeled label="How to reach it">
                  <SegmentedSwitch
                    label="How to reach it"
                    options={[
                      { id: 'direct', label: 'Directly' },
                      { id: 'ssh', label: 'Through SSH' },
                      { id: 'kubernetes', label: 'Kubernetes' },
                    ]}
                    value={form.route as 'direct' | 'ssh' | 'kubernetes'}
                    onChange={(route) => set({ route, hostSource: route === 'ssh' && form.hostSource === 'none' ? 'server' : form.hostSource })}
                  />
                </Labeled>
                {form.route === 'kubernetes' ? (
                  <KubernetesFields form={form} port={port} set={set} setPort={setPort} />
                ) : (
                  <>
                    {form.route === 'ssh' && <ServerSelect label="SSH server" form={form} set={set} />}
                    {byUri ? (
                      <LabeledField label="Connection URI" note={uri ? undefined : 'A user name and password in it are moved to the next step.'}>
                        <Input
                          value={form.uri}
                          onChange={(e) => set({ uri: e.target.value })}
                          onPaste={(e) => {
                            // Handled here so that a pasted password never shows.
                            const el = e.currentTarget
                            const whole = el.selectionStart === 0 && el.selectionEnd === el.value.length
                            const pasted = whole ? readUri(e.clipboardData.getData('text')) : null
                            if (!pasted) return
                            e.preventDefault()
                            if (pasted.password) setPassword(pasted.password)
                            set({ uri: pasted.rest, user: pasted.user || form.user })
                          }}
                          onBlur={takeAccount}
                          placeholder="mongodb+srv://cluster0.example.mongodb.net/"
                          autoComplete="off"
                          spellCheck={false}
                          autoFocus
                          className={MONO}
                        />
                        <UriNote uri={form.uri} />
                      </LabeledField>
                    ) : (
                    <div className="grid grid-cols-[1fr_7rem] gap-3">
                      <LabeledField label="Host name or IP address" note={form.route === 'ssh' ? 'As the SSH server sees it. 127.0.0.1 is the server itself.' : undefined}>
                        <Input
                          value={form.host}
                          onChange={(e) => set({ host: e.target.value })}
                          placeholder={form.route === 'ssh' ? '127.0.0.1' : '10.0.2.10'}
                          spellCheck={false}
                          autoFocus
                          className={MONO}
                        />
                      </LabeledField>
                      <LabeledField label={form.engine === 'clickhouse' ? 'HTTP port' : 'Port'}>
                        <Input inputMode="numeric" value={port} onChange={(e) => { setPort(e.target.value); setResult(null) }} className={MONO} />
                      </LabeledField>
                    </div>
                    )}
                  </>
                )}
                <div className={mongo ? 'grid grid-cols-[1fr_12rem] gap-3' : 'contents'}>
                  <LabeledField label="Name">
                    <Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={form.kubeService || (byUri ? uri?.hosts[0] : form.host) || 'orders-db'} />
                  </LabeledField>
                  {mongo && (
                    <LabeledField label="Connection timeout (seconds)">
                      <Input inputMode="numeric" value={timeout} onChange={(e) => { setTimeoutText(e.target.value); setResult(null) }} placeholder="8" />
                    </LabeledField>
                  )}
                </div>
              </>
            )}
            {step === 1 && <SignInStep form={form} set={set} password={password} setPassword={(p) => { setPassword(p); setResult(null) }} saved={!!instance} uriTls={uri ? uri.tls : null} />}
            {step === 2 && (
              <MonitoringStep form={form} set={set} interval={interval} setInterval={(v) => { setIntervalText(v); setResult(null) }} tags={tags} setTags={setTags} atlas={!!uri?.atlas} />
            )}
            {last && (
              <>
                {test.isPending && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner /> Testing the connection…
                  </p>
                )}
                {test.error && <ErrorBox message={String(test.error)} />}
                {result && !test.isPending && (
                  <>
                    <Outcome result={result} />
                    <Checks checks={result.checks} />
                  </>
                )}
                {!test.isPending && (
                  <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => test.mutate()}>
                    Test connection
                  </Button>
                )}
              </>
            )}
          </div>
          {save.error && <ErrorBox message={String(save.error)} />}
          <DialogFooter className="items-center">
            {!last && problem[step] && <span className="mr-auto text-xs text-muted-foreground">{problem[step]}</span>}
            <Button type="button" variant="ghost" onClick={step === 0 ? onClose : () => setStep(step - 1)} disabled={save.isPending}>
              {step === 0 ? 'Cancel' : 'Back'}
            </Button>
            {instance && !last && (
              <Button type="button" variant="outline" disabled={busy || !complete} onClick={() => save.mutate()}>
                Save
              </Button>
            )}
            <Button type="submit" disabled={busy || (last ? !complete : !!problem[step])}>
              {save.isPending && <Spinner />}
              {last ? (instance ? 'Save' : result?.checks.some((c) => c.state === 'failed') ? 'Add anyway' : 'Add database') : 'Next'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type Fields = { form: Instance; set: (change: Partial<Instance>) => void }

function ServerSelect({ label, note, form, set }: Fields & { label: string; note?: string }) {
  const servers = useServersStore((s) => s.servers)
  return (
    <Labeled label={label} note={servers.length === 0 ? 'There are none yet. Add the server in Servers first.' : note}>
      <OptionSelect
        label={label}
        placeholder="Choose a server"
        disabled={servers.length === 0}
        options={servers.map((s) => ({ id: s.id, label: `${s.name} · ${s.host}` }))}
        value={form.serverId}
        onChange={(serverId) => set({ serverId })}
      />
    </Labeled>
  )
}

function KubernetesFields({ form, port, set, setPort }: Fields & { port: string; setPort: (port: string) => void }) {
  const contexts = useQuery({ queryKey: ['database-contexts'], queryFn: () => api.listContexts(), enabled: true, retry: false })
  const services = useQuery({
    queryKey: ['database-services', form.kubeContext],
    queryFn: () => dbApi.findServices(form.kubeContext),
    enabled: form.kubeContext !== '',
    retry: false,
    staleTime: 0,
  })
  const options = (services.data ?? []).map((s) => ({
    id: `${s.namespace}/${s.name}/${s.port}`,
    label: `${s.namespace}/${s.name}:${s.port} · ${s.operator || engineLabel(s.engine)}`,
    service: s,
  }))
  return (
    <>
      <Labeled label="Cluster" note={contexts.error ? <span className="text-destructive">{String(contexts.error)}</span> : contexts.data?.contexts.length === 0 ? 'There are none yet. Add one in Cluster first.' : undefined}>
        <OptionSelect
          label="Cluster"
          disabled={!contexts.data?.contexts.length}
          placeholder={contexts.isPending ? 'Loading…' : 'Choose a cluster'}
          options={(contexts.data?.contexts ?? []).map((c) => ({ id: c.name, label: c.name }))}
          value={form.kubeContext}
          onChange={(kubeContext) => set({ kubeContext, kubeNamespace: '', kubeService: '' })}
        />
      </Labeled>
      {form.kubeContext && (
        <Labeled
          label="Database Services found"
          note={services.error ? <span className="text-destructive">{String(services.error)}</span> : services.data?.length === 0 ? 'None found. Enter the Service below.' : undefined}
        >
          <OptionSelect
            label="Database Service"
            placeholder={services.isFetching ? 'Looking…' : 'Choose a Service'}
            disabled={options.length === 0}
            options={options}
            value={`${form.kubeNamespace}/${form.kubeService}/${port}`}
            onChange={(id) => {
              const s = options.find((o) => o.id === id)!.service
              setPort(String(s.port))
              set({ kubeNamespace: s.namespace, kubeService: s.name, engine: s.engine })
            }}
          />
        </Labeled>
      )}
      <div className="grid grid-cols-[1fr_1fr_6rem] gap-3">
        <LabeledField label="Namespace">
          <Input value={form.kubeNamespace} onChange={(e) => set({ kubeNamespace: e.target.value })} spellCheck={false} className={MONO} />
        </LabeledField>
        <LabeledField label="Service">
          <Input value={form.kubeService} onChange={(e) => set({ kubeService: e.target.value })} spellCheck={false} className={MONO} />
        </LabeledField>
        <LabeledField label="Port">
          <Input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} className={MONO} />
        </LabeledField>
      </div>
    </>
  )
}

function SignInStep({ form, set, password, setPassword, saved, uriTls }: Fields & { password: string; setPassword: (p: string) => void; saved: boolean; uriTls: boolean | null }) {
  const [help, setHelp] = useState(false)
  const account = monitoringAccount(form.engine)
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <LabeledField label={form.engine === 'redis' || form.engine === 'mongodb' ? 'User (optional)' : 'User'}>
          <Input value={form.user} onChange={(e) => set({ user: e.target.value })} placeholder={form.engine === 'clickhouse' ? 'default' : 'db_monitor'} autoComplete="off" spellCheck={false} autoFocus />
        </LabeledField>
        <LabeledField label="Password" note="Kept in the system keyring. Without one it stays in memory until the application closes.">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={saved ? 'Unchanged' : ''} autoComplete="new-password" />
        </LabeledField>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <LabeledField label={{ redis: 'Database number (optional)', mongodb: 'Authentication database (optional)' }[form.engine] ?? 'Database (optional)'}>
          <Input value={form.database} onChange={(e) => set({ database: e.target.value })} placeholder={uriTls !== null ? 'As in the URI' : { postgresql: 'postgres', redis: '0', clickhouse: 'default', mongodb: 'admin' }[form.engine] ?? ''} spellCheck={false} />
        </LabeledField>
        <Labeled label="Encryption">
          <OptionSelect
            label="Encryption"
            options={[
              { id: 'off', label: uriTls === null ? 'Off' : uriTls ? 'TLS, as the URI says' : 'Off, as the URI says' },
              { id: 'require', label: 'TLS, any certificate' },
              { id: 'verify', label: 'TLS, check the certificate' },
            ]}
            value={form.tls}
            onChange={(tls) => set({ tls })}
          />
        </Labeled>
      </div>
      <div className="rounded-md border border-border">
        <button type="button" aria-expanded={help} onClick={() => setHelp(!help)} className="w-full px-3 py-2 text-left text-xs font-medium outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
          Create a read-only monitoring account
        </button>
        {help && (
          <div className="border-t border-border p-3">
            <p className="mb-2 text-xs text-muted-foreground">Run this on the database yourself. This application never does.</p>
            <div className="relative">
              <pre className="overflow-x-auto rounded bg-muted/50 p-2 pr-9 font-mono text-[11px] whitespace-pre-wrap">{account}</pre>
              <CopyButton value={account} toastLabel="the commands" ariaLabel="Copy the commands" className="absolute top-1.5 right-1.5" />
            </div>
          </div>
        )}
      </div>
    </>
  )
}

function MonitoringStep({ form, set, interval, setInterval, tags, setTags, atlas }: Fields & { atlas: boolean; interval: string; setInterval: (v: string) => void; tags: string; setTags: (v: string) => void }) {
  const load = useServersStore((s) => s.load)
  useEffect(() => {
    void load()
  }, [load])
  const sources = [
    { id: 'none', label: form.route === 'kubernetes' ? 'Kubernetes metrics (CPU and RAM)' : form.engine === 'clickhouse' ? 'ClickHouse itself' : 'None, show N/A' },
    { id: 'server', label: 'A server from Servers, over SSH' },
    { id: 'local', label: 'This computer' },
    { id: 'prometheus', label: 'Prometheus with node_exporter' },
  ]
  const files = form.hostSource === 'server' || form.hostSource === 'local'
  return (
    <>
      <Labeled label="CPU, RAM and disk come from">
        <OptionSelect label="CPU, RAM and disk come from" options={sources} value={form.hostSource} onChange={(hostSource) => set({ hostSource, backupSource: hostSource === 'server' || hostSource === 'local' ? form.backupSource : 'none' })} />
      </Labeled>
      {atlas && (
        <p className="text-[11px] text-muted-foreground">
          Atlas does not tell CPU, RAM and disk over a connection URI. They need the monitoring API of Atlas, which is not supported here, and show as N/A.
        </p>
      )}
      {form.hostSource === 'server' && <ServerSelect label="Server the database runs on" note="Uses a connection of its own. No SSH session has to be open." form={form} set={set} />}
      {form.hostSource === 'prometheus' && (
        <div className="grid grid-cols-2 gap-3">
          <LabeledField label="Prometheus address">
            <Input value={form.prometheusUrl} onChange={(e) => set({ prometheusUrl: e.target.value })} placeholder="http://10.0.2.5:9090" spellCheck={false} className={MONO} />
          </LabeledField>
          <LabeledField label="Instance label">
            <Input value={form.prometheusInstance} onChange={(e) => set({ prometheusInstance: e.target.value })} placeholder="10.0.2.10:9100" spellCheck={false} className={MONO} />
          </LabeledField>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <LabeledField label="Read every (seconds)">
          <Input inputMode="numeric" value={interval} onChange={(e) => setInterval(e.target.value)} />
        </LabeledField>
        <LabeledField label="Environment (optional)">
          <Input value={form.environment} onChange={(e) => set({ environment: e.target.value })} placeholder="Production" />
        </LabeledField>
        <LabeledField label="Cluster name (optional)" note="Databases with the same name are shown as one cluster.">
          <Input value={form.cluster} onChange={(e) => set({ cluster: e.target.value })} />
        </LabeledField>
        <LabeledField label="Tags, separated by commas (optional)">
          <Input value={tags} onChange={(e) => setTags(e.target.value)} />
        </LabeledField>
      </div>
      {files && (
        <>
          <LabeledField label="Log file (optional)" note="Only needed when the database does not tell where its log is.">
            <Input value={form.logPath} onChange={(e) => set({ logPath: e.target.value })} placeholder={`/var/log/${form.engine}/…`} spellCheck={false} className={MONO} />
          </LabeledField>
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Watch backups">
              <OptionSelect
                label="Watch backups"
                options={[
                  { id: 'none', label: 'No' },
                  { id: 'folder', label: 'Files in a folder' },
                  ...(form.engine === 'postgresql' ? [{ id: 'pgbackrest', label: 'pgBackRest' }] : []),
                ]}
                value={form.backupSource}
                onChange={(backupSource) => set({ backupSource })}
              />
            </Labeled>
            {form.backupSource !== 'none' && (
              <LabeledField label="Overdue after (hours)">
                <Input inputMode="numeric" value={form.backupMaxAgeHours} onChange={(e) => set({ backupMaxAgeHours: Number(e.target.value.replace(/\D/g, '')) })} />
              </LabeledField>
            )}
          </div>
          {form.backupSource !== 'none' && (
            <LabeledField label={form.backupSource === 'folder' ? 'Backup folder' : 'Stanza (optional)'}>
              <Input value={form.backupPath} onChange={(e) => set({ backupPath: e.target.value })} placeholder={form.backupSource === 'folder' ? '/var/backups/postgres' : 'main'} spellCheck={false} className={MONO} />
            </LabeledField>
          )}
        </>
      )}
    </>
  )
}

const CHECK: Record<string, { icon: typeof CircleCheck; tone: HealthTone; label: string }> = {
  ok: { icon: CircleCheck, tone: 'good', label: 'Passed' },
  warning: { icon: TriangleAlert, tone: 'warning', label: 'Warning' },
  failed: { icon: CircleAlert, tone: 'bad', label: 'Failed' },
  skipped: { icon: CircleMinus, tone: 'none', label: 'Skipped' },
}

const OUTCOME: Record<string, { label: string; tone: HealthTone }> = {
  ok: { label: 'Connection Successful', tone: 'good' },
  permissions: { label: 'Insufficient Permissions', tone: 'warning' },
  auth: { label: 'Authentication Failed', tone: 'bad' },
  dns: { label: 'DNS Resolution Failed', tone: 'bad' },
  tls: { label: 'TLS/SSL Error', tone: 'bad' },
  timeout: { label: 'Connection Timeout', tone: 'bad' },
  uri: { label: 'Invalid Connection URI', tone: 'bad' },
}

function Outcome({ result }: { result: TestResult }) {
  const { label, tone } = OUTCOME[result.outcome] ?? { label: 'Connection Failed', tone: 'bad' }
  const Icon = tone === 'good' ? CircleCheck : tone === 'warning' ? TriangleAlert : CircleAlert
  return (
    <p role="status" className={cn('flex items-center gap-2 text-sm font-medium', TONE_TEXT[tone])}>
      <Icon className="size-4" /> {label}
      {result.latencyMs !== null && <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">Latency {result.latencyMs.toFixed(1)} ms</span>}
    </p>
  )
}

function UriNote({ uri }: { uri: string }) {
  const kind = uriKind(uri)
  if (!kind) return null
  return <span className="self-start rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium">{URI_KIND[kind]}</span>
}

function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul aria-label="Test results" className="rounded-md border border-border">
      {checks.map((c) => {
        const { icon: Icon, tone, label } = CHECK[c.state] ?? CHECK.skipped
        return (
          <li key={c.name} className="flex gap-2 border-b border-border/60 px-3 py-2 text-sm last:border-b-0">
            <Icon role="img" aria-label={label} className={cn('mt-0.5 size-4 shrink-0', TONE_TEXT[tone])} />
            <span className="w-36 shrink-0 font-medium">{c.name}</span>
            <span className="min-w-0 text-xs leading-5 break-words text-muted-foreground">{c.text || (c.state === 'skipped' ? 'Not tested' : '')}</span>
          </li>
        )
      })}
    </ul>
  )
}
