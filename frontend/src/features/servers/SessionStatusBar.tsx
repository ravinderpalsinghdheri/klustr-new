import type { ReactNode } from 'react'
import { Plug, Unplug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Server, SessionState } from '@/store/servers'
import { SESSION_DOT, SESSION_LABEL, SESSION_TEXT } from './sessionState'
import { AUTH_LABELS } from './signIn'

const isIP = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')

type Props = {
  server: Server
  state: SessionState
  readOnly: boolean
  onDisconnect: () => void
  onReconnect: () => void
}

export function SessionStatusBar({ server, state, readOnly, onDisconnect, onReconnect }: Props) {
  return (
    <div
      role="group"
      aria-label="SSH connection"
      className="flex h-8 shrink-0 items-center gap-4 border-t border-border px-3 text-xs"
    >
      <span role="status" className={cn('inline-flex shrink-0 items-center gap-1.5 font-medium', SESSION_TEXT[state])}>
        <span aria-hidden className={cn('size-2 rounded-full', SESSION_DOT[state])} />
        {SESSION_LABEL[state]}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto [scrollbar-width:none]">
        <Field label="User">{server.user}</Field>
        <Field label={isIP(server.host) ? 'IP' : 'Host'}>{server.host}</Field>
        <Field label="Port">{server.port}</Field>
        <Field label="Auth">{AUTH_LABELS[server.auth] ?? server.auth}</Field>
      </div>
      {state === 'disconnected' ? (
        <Button size="xs" variant="outline" className="shrink-0" disabled={readOnly} onClick={onReconnect}>
          <Plug />
          Reconnect
        </Button>
      ) : (
        <Button
          size="xs"
          variant="outline"
          className="shrink-0 text-destructive hover:text-destructive"
          title="Close the SSH connection of this tab"
          onClick={onDisconnect}
        >
          <Unplug />
          Disconnect
        </Button>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono">{children}</span>
    </span>
  )
}
