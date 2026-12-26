import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { TerminalContextMenu } from '@/features/_shared/TerminalContextMenu'
import { cn } from '@/lib/utils'
import { shellApi, type ShellInfo } from './api'
import { createShellTerminal, type ShellTerminal } from './shellTerminal'

export type PaneHandle = { focus: () => void; copyOutput: () => void; clear: () => void }

// The screen of one session. It stays mounted as long as its tab, so switching
// tabs loses nothing.
export function TerminalPane({ info, active, ref }: { info: ShellInfo; active: boolean; ref?: Ref<PaneHandle> }) {
  const host = useRef<HTMLDivElement>(null)
  const terminal = useRef<ShellTerminal | null>(null)
  const id = info.id

  useEffect(() => {
    if (!host.current) return
    const created = createShellTerminal(host.current, id)
    terminal.current = created
    created.fit()
    // Only now is there someone to listen to the output.
    shellApi
      .resize(id, created.term.cols, created.term.rows)
      .then(() => shellApi.connect(id))
      .catch((e) => created.term.writeln(`\x1b[31m# not connected: ${String(e)}\x1b[0m`))
    return () => {
      terminal.current = null
      created.dispose()
    }
  }, [id])

  useEffect(() => terminal.current?.show(info), [info])

  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      terminal.current?.fit()
      terminal.current?.term.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active])

  useImperativeHandle(ref, () => ({
    focus: () => terminal.current?.term.focus(),
    copyOutput: () => terminal.current?.copyOutput(),
    clear: () => terminal.current?.clear(),
  }), [])

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', !active && 'hidden')}>
      <TerminalContextMenu terminal={() => terminal.current?.term ?? null}>
        <div ref={host} className="min-h-0 flex-1 overflow-hidden bg-background px-2 py-1" />
      </TerminalContextMenu>
    </div>
  )
}
