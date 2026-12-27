import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Eraser, Maximize, Plus, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { TerminalAppearanceControls } from '@/features/_shared/TerminalAppearanceControls'
import { ConfirmDialog } from '@/features/servers/parts'
import { EventsOn } from '@/lib/runtime'
import { shellApi, type ShellInfo } from './api'
import { ConnectDialog } from './ConnectDialog'
import { ConnectionBar } from './ConnectionBar'
import { SignInPrompt } from './SignInPrompt'
import { ShellTabs } from './ShellTabs'
import { needOf } from './state'
import { closeTab, isActive, listenForStates, tabLabel, useShellStore, type ShellTab } from './store'
import type { PaneHandle } from './TerminalPane'

const TerminalPane = lazy(() => import('./TerminalPane').then((m) => ({ default: m.TerminalPane })))

export function ShellApp() {
  const tabs = useShellStore((s) => s.tabs)
  const activeId = useShellStore((s) => s.activeId)
  const [connecting, setConnecting] = useState(true)
  // The tab whose closing is being confirmed, or the window.
  const [closing, setClosing] = useState<ShellTab | 'window' | null>(null)
  // A prompt the user closed stays closed until the session asks again.
  const [dismissed, setDismissed] = useState<ShellInfo | null>(null)
  const panes = useRef(new Map<string, PaneHandle>())

  useEffect(() => listenForStates(), [])
  useEffect(() => EventsOn('shell:confirm-close', () => setClosing('window')), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F11') return
      e.preventDefault()
      void shellApi.toggleFullscreen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pane = () => panes.current.get(useShellStore.getState().activeId ?? '')
  const focus = useCallback(() => panes.current.get(useShellStore.getState().activeId ?? '')?.focus(), [])
  // Once a dialog has let go of the focus.
  const focusSoon = () => void setTimeout(focus)

  const active = tabs.find((t) => t.info.id === activeId)
  const activeCount = tabs.filter((t) => isActive(t.info)).length
  const needs = active && needOf(active.info) && active.info !== dismissed
  // In the order they were opened, whatever the order of the tabs: moving a
  // terminal in the page would reset its scrolling.
  const mounted = [...tabs].sort((a, b) => a.info.id.localeCompare(b.info.id, undefined, { numeric: true }))

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-card px-1.5">
        <ShellTabs
          onSelect={(tab) => {
            useShellStore.getState().activate(tab.info.id)
            focus()
          }}
          onClose={(tab) => (isActive(tab.info) ? setClosing(tab) : closeTab(tab.info.id))}
          onNew={() => setConnecting(true)}
          onReordered={focus}
        />
        <div role="toolbar" aria-label="Terminal" className="flex shrink-0 items-center gap-0.5">
          <TerminalAppearanceControls sessionId={activeId} onDone={focus} />
          <Tool icon={Copy} label="Copy output" disabled={!active} onClick={() => pane()?.copyOutput()} />
          <Tool icon={Eraser} label="Clear terminal" disabled={!active} onClick={() => pane()?.clear()} />
          <Tool
            icon={Maximize}
            label="Fullscreen (F11)"
            onClick={() => {
              void shellApi.toggleFullscreen()
              focus()
            }}
          />
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        {tabs.length === 0 && (
          <div className="m-auto flex flex-col items-center gap-3 text-xs text-muted-foreground">
            No SSH sessions open.
            <Button size="sm" onClick={() => setConnecting(true)}>
              <Plus />
              New session
            </Button>
          </div>
        )}
        <Suspense fallback={<p className="m-auto text-xs text-muted-foreground">Loading terminal…</p>}>
          {mounted.map(({ info }) => (
            <TerminalPane
              key={info.id}
              info={info}
              active={info.id === activeId}
              ref={(handle) => {
                if (handle) panes.current.set(info.id, handle)
                else panes.current.delete(info.id)
              }}
            />
          ))}
        </Suspense>
      </main>
      {active && <ConnectionBar info={active.info} onAction={focus} />}

      {connecting && (
        <ConnectDialog
          onClose={() => {
            setConnecting(false)
            focusSoon()
          }}
        />
      )}
      {needs && !connecting && !closing && (
        <SignInPrompt
          key={active.info.id}
          info={active.info}
          onClose={() => {
            setDismissed(active.info)
            focusSoon()
          }}
        />
      )}
      {closing && (
        <ConfirmDialog
          title={closing === 'window' ? 'Close this window?' : 'Close SSH session?'}
          action={closing === 'window' ? 'Close window' : 'Close session'}
          destructive
          onConfirm={() => {
            if (closing === 'window') void shellApi.closeWindow()
            else closeTab(closing.info.id)
          }}
          onClose={() => {
            setClosing(null)
            focusSoon()
          }}
        >
          {closing === 'window'
            ? `This will disconnect ${activeCount} session${activeCount === 1 ? '' : 's'}. Any running commands may stop.`
            : `This will disconnect from ${tabLabel(closing)}. Any running command may stop.`}
        </ConfirmDialog>
      )}
      <Toaster position="bottom-right" />
    </div>
  )
}

function Tool({ icon: Icon, label, disabled, onClick }: { icon: LucideIcon; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon />
    </Button>
  )
}
