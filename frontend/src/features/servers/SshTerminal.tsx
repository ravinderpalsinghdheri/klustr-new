import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { toast } from 'sonner'
import { TerminalContextMenu } from '@/features/_shared/TerminalContextMenu'
import { SHELL_TERMINAL_OPTIONS } from '@/features/_shared/terminalOptions'
import { copySelection, installClipboardBindings, writeClipboard } from '@/features/_shared/xtermClipboard'
import { xtermThemeFor } from '@/features/_shared/xtermTheme'
import { api } from '@/lib/api'
import { EventsOn } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { serverById, useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { highlightShell } from './shellHighlight'

export type SshTerminalHandle = {
  focus: () => void
  copyOutput: () => void
  clear: () => void
  reconnect: () => void
  disconnect: () => void
}

type Props = {
  sessionId: string
  serverId: string
  active: boolean
  // The panel is on screen, not hidden.
  visible: boolean
  ref?: Ref<SshTerminalHandle>
}

type Engine = SshTerminalHandle & { term: Terminal; fit: () => void; recolor: () => void; dispose: () => void }

function outputOf(term: Terminal): string {
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    // A row that goes on in the next one keeps its trailing spaces.
    const text = line.translateToString(!buffer.getLine(y + 1)?.isWrapped)
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return lines.join('\n').trimEnd()
}

// What a program that was cut off, such as an editor, left switched on.
function resetModes(term: Terminal) {
  if (term.buffer.active.type === 'alternate') term.write('\x1b[?1049l')
  term.write('\x1b[!p\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l')
}

function createEngine(host: HTMLElement, sessionId: string, serverId: string): Engine {
  const term = new Terminal({
    ...SHELL_TERMINAL_OPTIONS,
    // xterm asks for this before it lets highlightShell colour the text.
    allowProposedApi: true,
    theme: xtermThemeFor(useUIStore.getState().themeId),
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.open(host)
  installClipboardBindings(term)
  const highlight = highlightShell(term)
  const setState = useServersStore.getState().setSessionState

  let shellId: string | null = null
  let drop = () => {}

  const fit = () => {
    if (host.offsetWidth === 0) return
    fitAddon.fit()
    if (shellId) api.resizeServerTerminal(shellId, term.cols, term.rows).catch(() => {})
  }

  const ended = (note: string) => {
    shellId = null
    resetModes(term)
    term.writeln(`\r\n${note}`)
    setState(sessionId, 'disconnected')
  }

  const connect = () => {
    const name = serverById(useServersStore.getState().servers, serverId)?.name ?? ''
    term.writeln(`\x1b[2m# connecting to ${name}\x1b[0m`)
    setState(sessionId, 'connecting')
    let dropped = false
    let unsubscribe = () => {}
    drop = () => {
      dropped = true
      unsubscribe()
      if (shellId) api.stopServerTerminal(shellId).catch(() => {})
      shellId = null
    }
    api
      .openServerTerminal(serverId, term.cols, term.rows)
      .then((id) => {
        if (dropped) {
          api.stopServerTerminal(id).catch(() => {})
          return
        }
        shellId = id
        const stopOutput = EventsOn(`term:out:${id}`, (data: string) => term.write(data))
        const stopClose = EventsOn(`term:close:${id}`, (problem: string) => {
          unsubscribe()
          ended(problem ? `\x1b[31m# disconnected: ${problem}\x1b[0m` : '\x1b[2m# disconnected\x1b[0m')
        })
        unsubscribe = () => {
          stopOutput()
          stopClose()
        }
        setState(sessionId, 'connected')
        api.attachServerTerminal(id).catch(() => {})
        // The panel may have been resized while the connection was being made.
        fit()
      })
      .catch((e: unknown) => {
        if (!dropped) ended(`\x1b[31m# not connected: ${e instanceof Error ? e.message : String(e)}\x1b[0m`)
      })
  }

  const observer = new ResizeObserver(fit)
  observer.observe(host)
  term.onData((data) => {
    if (shellId) api.sendServerTerminalInput(shellId, data).catch(() => {})
  })
  fit()
  connect()

  return {
    term,
    fit,
    recolor: () => {
      term.options.theme = xtermThemeFor(useUIStore.getState().themeId)
      highlight.refresh()
    },
    focus: () => term.focus(),
    copyOutput: () => {
      term.focus()
      if (term.hasSelection()) {
        void copySelection(term)
        return
      }
      void writeClipboard(outputOf(term)).then((ok) => {
        if (ok) toast.success('Terminal output copied')
        else toast.error('Could not copy to the clipboard')
      })
    },
    clear: () => {
      term.clear()
      highlight.refresh()
      term.focus()
    },
    reconnect: () => {
      drop()
      resetModes(term)
      term.writeln('')
      connect()
      term.focus()
    },
    disconnect: () => {
      if (shellId) {
        // The tab turns red once the connection reports that it is closed.
        api.stopServerTerminal(shellId).catch((e) => toast.error('Could not disconnect', { description: String(e) }))
        return
      }
      drop()
      ended('\x1b[2m# cancelled\x1b[0m')
    },
    dispose: () => {
      drop()
      observer.disconnect()
      term.dispose()
    },
  }
}

// One SSH connection and its screen. It stays mounted as long as its tab, so
// switching tabs loses nothing.
export function SshTerminal({ sessionId, serverId, active, visible, ref }: Props) {
  const themeId = useUIStore((s) => s.themeId)
  const hostRef = useRef<HTMLDivElement>(null)
  const engine = useRef<Engine | null>(null)

  useEffect(() => {
    if (!hostRef.current) return
    const created = createEngine(hostRef.current, sessionId, serverId)
    engine.current = created
    return () => {
      engine.current = null
      created.dispose()
    }
  }, [sessionId, serverId])

  useEffect(() => engine.current?.recolor(), [themeId])

  useEffect(() => {
    if (!active || !visible) return
    const frame = requestAnimationFrame(() => {
      engine.current?.fit()
      engine.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, visible])

  useImperativeHandle(ref, () => ({
    focus: () => engine.current?.focus(),
    copyOutput: () => engine.current?.copyOutput(),
    clear: () => engine.current?.clear(),
    reconnect: () => engine.current?.reconnect(),
    disconnect: () => engine.current?.disconnect(),
  }), [])

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', !active && 'hidden')}>
      <TerminalContextMenu terminal={() => engine.current?.term ?? null}>
        <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden bg-background px-2 py-1" />
      </TerminalContextMenu>
    </div>
  )
}
