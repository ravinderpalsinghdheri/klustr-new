import type { ReactNode } from 'react'
import { RefreshCw, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { AUTH_LABELS } from '@/features/servers/signIn'
import { shellApi, type ShellInfo } from './api'
import { describe } from './state'
import { isActive, persistAutoReconnect } from './store'

const clock = (iso: string) => new Date(iso).toLocaleTimeString()

const run = (action: Promise<void>) => void action.catch((e) => toast.error(String(e)))

export function ConnectionBar({ info, onAction }: { info: ShellInfo; onAction: () => void }) {
  const state = describe(info)
  const working = isActive(info)
  const online = info.state === 'connected' || info.state === 'checking'
  return (
    <div
      role="group"
      aria-label="SSH connection"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-card px-3 py-1 text-xs"
    >
      <span role="status" title={info.problem || undefined} className={cn('inline-flex shrink-0 items-center gap-1.5 font-medium', state.text)}>
        <span aria-hidden className={cn('size-2 rounded-full', state.dot)} />
        {state.label}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        <Field label="Server">{`${info.user}@${info.host}:${info.port}`}</Field>
        <Field label="Auth">{AUTH_LABELS[info.auth] ?? info.auth}</Field>
        {info.nextAttemptAt && <Field label="Next attempt">{clock(info.nextAttemptAt)}</Field>}
        {info.lastCheckAt && <Field label="Last check">{clock(info.lastCheckAt)}</Field>}
        {online && info.latencyMillis >= 0 && <Field label="Response">{info.latencyMillis > 0 ? `${info.latencyMillis} ms` : '< 1 ms'}</Field>}
      </div>
      <label
        className="flex shrink-0 cursor-pointer items-center gap-1.5 text-muted-foreground"
        title={`Connects again when the connection is lost, at most ${info.maxAttempts} times`}
      >
        <Checkbox
          checked={info.autoReconnect}
          onChange={() => {
            persistAutoReconnect(!info.autoReconnect)
            run(shellApi.setAutoReconnect(info.id, !info.autoReconnect))
          }}
        />
        Auto-reconnect
      </label>
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          run(shellApi.connect(info.id))
          onAction()
        }}
      >
        <RefreshCw />
        Reconnect
      </Button>
      <Button
        size="xs"
        variant="outline"
        className="text-destructive hover:text-destructive"
        disabled={!working}
        onClick={() => {
          run(shellApi.disconnect(info.id))
          onAction()
        }}
      >
        <Unplug />
        {working && !online ? 'Cancel' : 'Disconnect'}
      </Button>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="truncate font-mono">{children}</span>
    </span>
  )
}
