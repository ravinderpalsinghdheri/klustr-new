import { useEffect, useRef, useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import type { Server } from '@/store/servers'
import { FilterInput, selectClass } from './parts'

export function LogsDialog({ server, service = '', onClose }: { server: Server; service?: string; onClose: () => void }) {
  const [result, setResult] = useState<{ request: string; text: string | null; error: string | null } | null>(null)
  const [lines, setLines] = useState(200)
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState('')
  const boxRef = useRef<HTMLPreElement>(null)
  const request = `${lines}/${reload}`
  const loading = result?.request !== request
  const text = result?.text ?? null
  const error = result?.error ?? null

  useEffect(() => {
    let cancelled = false
    api
      .getServerLogs(server.id, service, lines)
      .then((out) => !cancelled && setResult({ request, text: out, error: null }))
      .catch((e) => !cancelled && setResult({ request, text: null, error: String(e) }))
    return () => {
      cancelled = true
    }
  }, [server.id, service, lines, request])
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [text])

  const q = filter.trim().toLowerCase()
  const shown = q
    ? (text ?? '')
        .split('\n')
        .filter((line) => line.toLowerCase().includes(q))
        .join('\n')
    : text

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{service ? `${service} logs` : 'System logs'}</DialogTitle>
          <DialogDescription>{server.name}, newest at the bottom</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <FilterInput value={filter} onChange={setFilter} placeholder="Filter lines" />
          <select
            aria-label="Number of lines"
            value={lines}
            onChange={(e) => setLines(Number(e.target.value))}
            className={`${selectClass} !h-7 !w-auto`}
          >
            {[200, 500, 2000].map((n) => (
              <option key={n} value={n}>
                {n} lines
              </option>
            ))}
          </select>
          <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)} disabled={loading}>
            <RefreshCcw className={loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
        </div>
        {error ? (
          <ErrorBox message={error} />
        ) : (
          <pre
            ref={boxRef}
            className="allow-select h-[55vh] overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words"
          >
            {text === null ? 'Loading…' : shown || (q ? 'No lines match.' : 'No log entries.')}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  )
}
