import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { AuditDetail, AuditFilter, AuditPage } from '@/lib/api.generated'
import { EventsOn } from '@/lib/runtime'

// The history says it changed once its writes are done; a burst of them is
// one reload.
const RELOAD_DELAY = 400

// useHistoryChanges counts the history's changes, for effects to reload on.
export function useHistoryChanges(): number {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = EventsOn('audit:changed', () => {
      clearTimeout(timer)
      timer = setTimeout(() => setRevision((n) => n + 1), RELOAD_DELAY)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [])
  return revision
}

type Loaded<T> = { data: T | null; error: string; loading: boolean }

// useLoad runs load(key) whenever key or the history changes, and keeps the
// last answer while the next one comes. An answer that is overtaken is
// dropped. load must be a stable function.
export function useLoad<T>(key: string | null, revision: number, load: (key: string) => Promise<T>): Loaded<T> {
  const [answer, setAnswer] = useState<{ for: string; data: T | null; error: string }>({ for: '', data: null, error: '' })
  const wanted = key === null ? null : `${revision}\n${key}`
  useEffect(() => {
    if (wanted === null || key === null) return
    let current = true
    load(key)
      .then((data) => current && setAnswer({ for: wanted, data, error: '' }))
      .catch((e) => current && setAnswer((a) => ({ for: wanted, data: a.data, error: String(e) })))
    return () => {
      current = false
    }
  }, [wanted, key, load])
  if (key === null) return { data: null, error: '', loading: false }
  return { data: answer.data, error: answer.error, loading: answer.for !== wanted }
}

const loadPage = (key: string) => api.listAccessSessions(JSON.parse(key) as AuditFilter)
const loadSession = (id: string) => api.getAccessSession(id)

export function useSessions(filter: AuditFilter, revision: number): Loaded<AuditPage> {
  return useLoad(JSON.stringify(filter), revision, loadPage)
}

export function useSession(id: string | null, revision: number): Loaded<AuditDetail> {
  return useLoad(id, revision, loadSession)
}

// useNow ticks once a second while on is set, for the time of open sessions.
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}
