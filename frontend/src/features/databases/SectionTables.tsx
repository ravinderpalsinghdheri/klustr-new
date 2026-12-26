import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { dbApi, type Table } from './api'
import { DataPanel, Problem } from './parts'

// Tables read from the database when they are looked at, and again on demand.
export function SectionTables({ id, section }: { id: string; section: string }) {
  const [state, setState] = useState<{ tables: Table[]; at: Date } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const request = useRef(0)
  const read = useCallback(() => {
    const mine = ++request.current
    dbApi
      .section(id, section)
      .then((tables) => {
        if (mine !== request.current) return
        setState({ tables, at: new Date() })
        setError('')
      })
      .catch((e) => mine === request.current && setError(String(e)))
      .finally(() => mine === request.current && setBusy(false))
  }, [id, section])
  useEffect(() => {
    read()
    const latest = request
    return () => void latest.current++
  }, [read])
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
        {state && <span className="tabular-nums">Read at {state.at.toLocaleTimeString()}</span>}
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            read()
          }}
        >
          {busy ? <Spinner /> : <RefreshCcw />} Read again
        </Button>
      </div>
      {error && <Problem>{error}</Problem>}
      {state?.tables.map((t) => <DataPanel key={t.title} table={t} />)}
    </div>
  )
}
