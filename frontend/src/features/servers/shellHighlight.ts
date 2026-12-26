import type { IBufferLine, IDecoration, IMarker, Terminal } from '@xterm/xterm'

// The end of a prompt: user@host:~$, [user@host ~]#, bash-5.1$ or a bare $.
const PROMPT = /^(?:\([\w.-]+\) ?)?(?:\[[\w.-]+@[\w.-]+[^\]]*\][$#%>]|[\w.-]+@[\w.-]+[: ][^$#%>]*[$#%>]|(?:ba|z|k|da)?sh-[\d.]+[$#]|\$)(?= |$)/

const FAILURE = [
  /: (?:command )?not found$/,
  /^(?:bash|sh|zsh|dash|ksh|-bash|-sh): /,
  /^[\w./-]+: .*(?:No such file or directory|Permission denied|Operation not permitted|Connection refused|Connection timed out|Is a directory|Not a directory)\b/,
  /^(?:\w+: )?(?:error|fatal|panic|E|ERROR|FATAL|Error)(?:\[\w+\])?: /,
  /^(?:Failed to |Traceback \(most recent call last\)|Segmentation fault|Killed$)/,
]

const SUCCESS = /\bactive \((?:running|exited)\)|\[ *OK *\]|\b(?:successfully|succeeded|SUCCESS|Success)\b/g

export type Span = { from: number; to: number; tone: 'success' | 'failure' }

// The shell only sends text, so what is a prompt or an error is told by its
// usual wording. The exit status of a command is not known here.
export function spansOf(text: string): Span[] {
  const prompt = PROMPT.exec(text)
  if (prompt) return [{ from: 0, to: prompt[0].length, tone: 'success' }]
  if (FAILURE.some((pattern) => pattern.test(text))) return [{ from: 0, to: text.length, tone: 'failure' }]
  return [...text.matchAll(SUCCESS)].map((m) => ({ from: m.index, to: m.index + m[0].length, tone: 'success' }))
}

// Columns of a span the server left in the default colour; its own colours win.
function plainRuns(line: IBufferLine, from: number, to: number): [number, number][] {
  const runs: [number, number][] = []
  for (let x = from; x < to; x++) {
    if (!line.getCell(x)?.isFgDefault()) continue
    const last = runs[runs.length - 1]
    if (last && last[1] === x) last[1] = x + 1
    else runs.push([x, x + 1])
  }
  return runs
}

// Colours prompts, failures and successes on top of the output, which itself
// stays as the server sent it.
export function highlightShell(term: Terminal): { refresh: () => void } {
  let decorations: IDecoration[] = []
  let current: IDecoration[] = []
  let reached: IMarker | undefined

  const decorate = (y: number): IDecoration[] => {
    const buffer = term.buffer.active
    const line = buffer.getLine(y)
    // A wrapped row is the middle of a line: its start says nothing.
    if (!line || line.isWrapped) return []
    const text = line.translateToString(true)
    // Wide characters take two columns, which would shift every span.
    if (!text || /[^\u0020-\u024f\u2010-\u203a]/.test(text)) return []
    const added: IDecoration[] = []
    for (const span of spansOf(text)) {
      const { green, red } = term.options.theme ?? {}
      const foregroundColor = span.tone === 'success' ? green : red
      if (!foregroundColor) continue
      for (const [from, to] of plainRuns(line, span.from, span.to)) {
        const marker = term.registerMarker(y - buffer.baseY - buffer.cursorY)
        const decoration = term.registerDecoration({ marker, x: from, width: to - from, foregroundColor })
        if (decoration) added.push(decoration)
      }
    }
    return added
  }

  const scan = () => {
    const buffer = term.buffer.active
    if (buffer.type === 'alternate') return
    const cursor = buffer.baseY + buffer.cursorY
    const start = reached && !reached.isDisposed ? Math.min(reached.line, cursor) : buffer.baseY
    // The line the cursor was on may have changed since.
    for (const d of current) d.dispose()
    for (let y = start; y < cursor; y++) decorations.push(...decorate(y))
    current = decorate(cursor)
    if (decorations.length > 2000) decorations = decorations.filter((d) => !d.isDisposed)
    reached?.dispose()
    reached = term.registerMarker(0)
  }

  const refresh = () => {
    for (const d of [...decorations, ...current]) d.dispose()
    decorations = []
    current = []
    reached?.dispose()
    reached = undefined
    const buffer = term.buffer.active
    if (buffer.type === 'alternate') return
    for (let y = 0; y < buffer.baseY + buffer.cursorY; y++) decorations.push(...decorate(y))
    reached = term.registerMarker(0)
    scan()
  }

  let cols = term.cols
  term.onWriteParsed(scan)
  // New columns move the text to other rows.
  term.onResize((size) => {
    if (size.cols === cols) return
    cols = size.cols
    refresh()
  })
  return { refresh }
}
