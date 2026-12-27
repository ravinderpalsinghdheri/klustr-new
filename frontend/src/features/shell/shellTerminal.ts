import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { toast } from 'sonner'
import { followAppearance, initialAppearance } from '@/features/_shared/terminalAppearance'
import { SHELL_TERMINAL_OPTIONS } from '@/features/_shared/terminalOptions'
import { clipboardActionFor, copySelection, IS_MAC, pasteClipboard, writeClipboard } from '@/features/_shared/xtermClipboard'
import { xtermThemeFor } from '@/features/_shared/xtermTheme'
import { highlightShell } from '@/features/servers/shellHighlight'
import { EventsOn } from '@/lib/runtime'
import { useUIStore } from '@/store/ui'
import { shellApi, type ShellInfo } from './api'
import { noteFor } from './state'

export type ShellTerminal = {
  term: Terminal
  fit: () => void
  // Prints what happened to the connection.
  show: (info: ShellInfo) => void
  copyOutput: () => void
  clear: () => void
  dispose: () => void
}

function outputOf(term: Terminal): string {
  const buffer = term.buffer.active
  let text = ''
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    if (y > 0 && !line.isWrapped) text += '\n'
    // A row that goes on in the next one keeps its trailing spaces.
    text += line.translateToString(!buffer.getLine(y + 1)?.isWrapped)
  }
  return text.trimEnd()
}

// What a program that was cut off, such as an editor, left switched on.
function resetModes(term: Terminal) {
  if (term.buffer.active.type === 'alternate') term.write('\x1b[?1049l')
  term.write('\x1b[!p\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l')
}

// Ctrl+C copies while text is selected and interrupts otherwise, as in the
// other terminals. Ctrl+V pastes here as well.
function bindKeys(term: Terminal) {
  term.attachCustomKeyEventHandler((ev) => {
    const plain = ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey
    const action =
      !IS_MAC && plain && ev.key.toLowerCase() === 'v'
        ? 'paste'
        : clipboardActionFor(ev, { hasSelection: term.hasSelection(), isMac: IS_MAC })
    // F11 belongs to the window.
    if (!action) return ev.key !== 'F11'
    ev.preventDefault()
    if (ev.type === 'keydown') void (action === 'copy' ? copySelection(term) : pasteClipboard(term))
    return false
  })
}

export function createShellTerminal(host: HTMLElement, id: string): ShellTerminal {
  const term = new Terminal({
    ...SHELL_TERMINAL_OPTIONS,
    ...initialAppearance(id),
    // xterm asks for this before it lets highlightShell colour the text.
    allowProposedApi: true,
    theme: xtermThemeFor(useUIStore.getState().themeId),
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.open(host)
  bindKeys(term)
  const highlight = highlightShell(term)
  let shown: ShellInfo | null = null

  const fit = () => {
    if (host.offsetWidth === 0) return
    appearance.apply()
    const { cols, rows } = term
    fitAddon.fit()
    if (term.cols !== cols || term.rows !== rows) void shellApi.resize(id, term.cols, term.rows).catch(() => {})
  }
  const appearance = followAppearance(term, host, id, fit)
  const observer = new ResizeObserver(fit)
  observer.observe(host)
  term.onData((data) => void shellApi.send(id, data).catch(() => {}))
  const stopOutput = EventsOn(`shell:out:${id}`, (data: string) => term.write(data))

  return {
    term,
    fit,
    show: (info) => {
      const note = noteFor(shown, info)
      const connectedBefore = shown?.state === 'connected' || shown?.state === 'checking'
      shown = info
      if (!note) return
      if (connectedBefore) resetModes(term)
      const { baseY, cursorX, cursorY } = term.buffer.active
      term.writeln(baseY + cursorX + cursorY > 0 ? `\r\n${note}` : note)
    },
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
    dispose: () => {
      stopOutput()
      appearance.dispose()
      observer.disconnect()
      term.dispose()
    },
  }
}
