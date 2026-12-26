import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { FilterInput } from '@/features/servers/parts'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import { cn } from '@/lib/utils'
import { dbApi, type Log } from './api'
import { Empty, Panel } from './parts'

const LINE = { error: 'text-destructive', warning: 'text-amber-600 dark:text-amber-400' } as Record<string, string>

export function LogPanel({ id }: { id: string }) {
  const [kind, setKind] = useState<'server' | 'slow'>('server')
  const [severity, setSeverity] = useState('all')
  const [query, setQuery] = useState('')
  const [log, setLog] = useState<Log | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const request = useRef(0)
  const read = useCallback(() => {
    const mine = ++request.current
    dbApi
      .logs(id, kind, 500)
      .then((l) => {
        if (mine !== request.current) return
        setLog(l)
        setError('')
      })
      .catch((e) => {
        if (mine !== request.current) return
        setLog(null)
        setError(String(e))
      })
      .finally(() => mine === request.current && setBusy(false))
  }, [id, kind])
  useEffect(() => {
    read()
    const latest = request
    return () => void latest.current++
  }, [read])
  const q = query.trim().toLowerCase()
  const lines = (log?.lines ?? []).filter(
    (l) => (severity === 'all' || l.severity === severity || (severity === 'warning' && l.severity === 'error')) && (!q || `${l.time} ${l.text}`.toLowerCase().includes(q)),
  )
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedSwitch
          label="Log"
          options={[
            { id: 'server', label: 'Database log' },
            { id: 'slow', label: 'Slow queries' },
          ]}
          value={kind}
          onChange={(k) => {
            setKind(k)
            setBusy(true)
          }}
        />
        <OptionSelect
          label="Severity"
          size="sm"
          className="w-40 text-xs"
          options={[
            { id: 'all', label: 'All entries' },
            { id: 'warning', label: 'Warnings and errors' },
            { id: 'error', label: 'Errors' },
          ]}
          value={severity}
          onChange={setSeverity}
        />
        <FilterInput value={query} onChange={setQuery} placeholder="Search the log" />
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto text-xs"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            read()
          }}
        >
          {busy ? <Spinner /> : <RefreshCcw />} Read again
        </Button>
      </div>
      <Panel title={log?.source ? `Log from ${log.source}` : 'Log'}>
        {error || log?.note ? (
          <Empty>N/A. {error || log?.note}</Empty>
        ) : lines.length === 0 ? (
          <Empty>{busy ? 'Reading…' : 'No entries'}</Empty>
        ) : (
          <ol className="max-h-[60vh] overflow-auto py-1 font-mono text-xs">
            {lines.map((l, i) => (
              <li key={i} className="flex gap-3 px-3 py-0.5 hover:bg-muted/50">
                <span className="shrink-0 text-muted-foreground tabular-nums">{l.time}</span>
                <span className={cn('min-w-0 break-words whitespace-pre-wrap', LINE[l.severity])}>{l.text}</span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </div>
  )
}
