import { useEffect, useMemo, useState } from 'react'
import { Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, Download, MessageSquare, Settings2, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api } from '@/lib/api'
import type { AuditFilter, AuditRow } from '@/lib/api.generated'
import { cn } from '@/lib/utils'
import { useServersStore } from '@/store/servers'
import { OptionSelect } from '../OptionSelect'
import { FilterInput, ViewHeader } from '../parts'
import {
  ENV_LABEL,
  formatDate,
  formatDateTime,
  formatDuration,
  label,
  liveSeconds,
  RANGES,
  REF_TYPE_LABEL,
  rangeBounds,
  setTimeZone,
  timeZone,
  timeZoneOptions,
  STATUS_LABEL,
  STATUS_TEXT,
  timeSpan,
  TYPE_LABEL,
  type Range,
} from './format'
import { RetentionDialog } from './RetentionDialog'
import { SessionDetail } from './SessionDetail'
import { useHistoryChanges, useLoad, useNow, useSession, useSessions } from './useAccessHistory'

const PAGE_SIZES = [25, 50, 100, 200]
const ZONES = timeZoneOptions()
const ALL = ''

const options = (map: Record<string, string>, all: string) => [
  { id: ALL, label: all },
  ...Object.entries(map).map(([id, text]) => ({ id, label: text })),
]
const listOptions = (values: string[] | undefined, all: string) => [
  { id: ALL, label: all },
  ...(values ?? []).map((v) => ({ id: v, label: v })),
]

type Filters = {
  search: string
  serverId: string
  groupId: string
  environment: string
  status: string
  type: string
  user: string
  remoteUser: string
  sourceIp: string
  range: Range
  fromDate: string
  toDate: string
  bookmarked: boolean
  hasComments: boolean
  refType: string
  refId: string
  oldest: boolean
}

const blank = (serverId: string): Filters => ({
  search: '', serverId, groupId: ALL, environment: ALL, status: ALL, type: ALL, user: ALL, remoteUser: ALL, sourceIp: ALL,
  range: 'all', fromDate: '', toDate: '', bookmarked: false, hasComments: false, refType: ALL, refId: '', oldest: false,
})

const loadInfo = () => api.accessHistoryInfo()
const loadFacets = () => api.accessHistoryFacets()
const loadSummary = (serverId: string) => api.serverAccessSummary(serverId)

export function LogsView() {
  const servers = useServersStore((s) => s.servers)
  const groups = useServersStore((s) => s.groups)
  const logsFor = useServersStore((s) => s.logsFor)
  const [filters, setFilters] = useState<Filters>(() => blank(logsFor ?? ALL))
  const [search, setSearch] = useState('')
  const [refId, setRefId] = useState('')
  const [settings, setSettings] = useState(false)
  const [zone, setZone] = useState(timeZone)
  const [exporting, setExporting] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState<string | null>(null)
  const revision = useHistoryChanges()

  // A shortcut from a server's details narrows the history to it.
  const [shownFor, setShownFor] = useState(logsFor)
  if (shownFor !== logsFor) {
    setShownFor(logsFor)
    setFilters((f) => ({ ...f, serverId: logsFor ?? ALL }))
    setPage(1)
  }
  // Typing settles before it queries.
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((f) => (f.search === search ? f : { ...f, search }))
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((f) => (f.refId === refId ? f : { ...f, refId }))
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [refId])

  const change = (next: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...next }))
    setPage(1)
  }

  const filter = useMemo<AuditFilter>(() => {
    const { from, to } = rangeBounds(filters.range, filters.fromDate, filters.toDate, undefined, zone)
    const group = groups.find((g) => g.id === filters.groupId)
    return {
      from, to,
      serverId: filters.serverId,
      // An empty group matches nothing, as it should.
      serverIds: group ? (group.serverIds.length > 0 ? group.serverIds : ['']) : [],
      environment: filters.environment,
      status: filters.status,
      type: filters.type,
      remoteUser: filters.remoteUser,
      user: filters.user,
      sourceIp: filters.sourceIp,
      search: filters.search,
      bookmarked: filters.bookmarked,
      hasComments: filters.hasComments,
      refType: filters.refType,
      refId: filters.refId,
      oldest: filters.oldest,
      page,
      pageSize,
    }
  }, [filters, groups, page, pageSize, zone])

  const sessions = useSessions(filter, revision)
  const detail = useSession(selected, revision)
  const info = useLoad('info', revision, loadInfo)
  const facets = useLoad('facets', revision, loadFacets)
  const summary = useLoad(filters.serverId || null, revision, loadSummary)
  const rows = sessions.data?.rows ?? []
  const total = sessions.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const now = useNow(rows.some((r) => r.status === 'connected') || detail.data?.session.status === 'connected')
  const filtered =
    JSON.stringify({ ...filters, search: '' }) !== JSON.stringify({ ...blank(ALL), search: '' }) || filters.search !== ''

  const bookmark = (id: string, on: boolean) =>
    void api.setAccessSessionBookmark(id, on).catch((e) => toast.error('The bookmark was not saved', { description: String(e) }))

  const exportAs = (format: 'csv' | 'json') => {
    setExporting(true)
    api
      .exportAccessHistory({ ...filter, page: 0, pageSize: 0 }, format)
      .then((path) => path && toast.success(`Exported ${total} session${total === 1 ? '' : 's'}`, { description: path }))
      .catch((e) => toast.error('The export failed', { description: String(e) }))
      .finally(() => setExporting(false))
  }

  const serverName = servers.find((s) => s.id === filters.serverId)?.name
  const count = sessions.data
    ? `${total} session${total === 1 ? '' : 's'}${serverName ? ` on ${serverName}` : ''}`
    : sessions.loading
      ? 'Loading…'
      : ''

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ViewHeader
          title="Logs"
          count={count}
          children={
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={exporting || total === 0}>
                    <Download className="size-3" />
                    Export
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => exportAs('csv')}>Export {total} as CSV</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => exportAs('json')}>Export {total} as JSON</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <OptionSelect
                size="sm"
                label="Time zone"
                value={zone}
                options={ZONES}
                onChange={(next) => {
                  setTimeZone(next)
                  setZone(timeZone())
                }}
              />
              <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => setSettings(true)}>
                <Settings2 className="size-3" />
                History settings
              </Button>
            </>
          }
          below={
            <>
              <FilterInput value={search} onChange={setSearch} placeholder="Search server, user, address or reason" />
              <OptionSelect
                size="sm"
                label="Server"
                value={filters.serverId}
                options={[{ id: ALL, label: 'All servers' }, ...servers.map((s) => ({ id: s.id, label: s.name }))]}
                onChange={(serverId) => change({ serverId })}
              />
              {groups.length > 0 && (
                <OptionSelect
                  size="sm"
                  label="Server group"
                  value={filters.groupId}
                  options={[{ id: ALL, label: 'All groups' }, ...groups.map((g) => ({ id: g.id, label: g.name }))]}
                  onChange={(groupId) => change({ groupId })}
                />
              )}
              <OptionSelect size="sm" label="Environment" value={filters.environment} options={options(ENV_LABEL, 'All environments')} onChange={(environment) => change({ environment })} />
              <OptionSelect size="sm" label="Status" value={filters.status} options={options(STATUS_LABEL, 'All statuses')} onChange={(status) => change({ status })} />
              <OptionSelect size="sm" label="Session type" value={filters.type} options={options(TYPE_LABEL, 'All types')} onChange={(type) => change({ type })} />
              <OptionSelect size="sm" label="User" value={filters.user} options={listOptions(facets.data?.users, 'All users')} onChange={(user) => change({ user })} />
              <OptionSelect
                size="sm"
                label="Remote user"
                value={filters.remoteUser}
                options={listOptions(facets.data?.remoteUsers, 'All remote users')}
                onChange={(remoteUser) => change({ remoteUser })}
              />
              <OptionSelect
                size="sm"
                label="Source IP"
                value={filters.sourceIp}
                options={listOptions(facets.data?.sourceIps, 'All source IPs')}
                onChange={(sourceIp) => change({ sourceIp })}
              />
              <OptionSelect size="sm" label="Date range" value={filters.range} options={RANGES} onChange={(range) => change({ range: range as Range })} />
              {filters.range === 'custom' && (
                <>
                  <input
                    type="date"
                    aria-label="From date"
                    value={filters.fromDate}
                    onChange={(e) => change({ fromDate: e.target.value })}
                    className="h-7 rounded border border-border bg-background px-2 text-xs text-foreground"
                  />
                  <input
                    type="date"
                    aria-label="To date"
                    value={filters.toDate}
                    onChange={(e) => change({ toDate: e.target.value })}
                    className="h-7 rounded border border-border bg-background px-2 text-xs text-foreground"
                  />
                </>
              )}
              <Button
                size="sm"
                variant={filters.environment === 'production' ? 'secondary' : 'ghost'}
                aria-pressed={filters.environment === 'production'}
                className="gap-1.5 text-xs"
                onClick={() => change({ environment: filters.environment === 'production' ? ALL : 'production' })}
              >
                <ShieldAlert className="size-3" />
                Production activity
              </Button>
              <Button
                size="sm"
                variant={filters.bookmarked ? 'secondary' : 'ghost'}
                aria-pressed={filters.bookmarked}
                className="gap-1.5 text-xs"
                onClick={() => change({ bookmarked: !filters.bookmarked })}
              >
                <Bookmark className="size-3" />
                Saved sessions
              </Button>
              <OptionSelect
                size="sm"
                label="Reference type"
                value={filters.refType}
                options={options(REF_TYPE_LABEL, 'All references')}
                onChange={(refType) => change({ refType })}
              />
              <FilterInput value={refId} onChange={setRefId} placeholder="Reference ID" />
              <Button
                size="sm"
                variant={filters.hasComments ? 'secondary' : 'ghost'}
                aria-pressed={filters.hasComments}
                className="gap-1.5 text-xs"
                onClick={() => change({ hasComments: !filters.hasComments })}
              >
                <MessageSquare className="size-3" />
                With comments
              </Button>
              <OptionSelect
                size="sm"
                label="Sort"
                value={filters.oldest ? 'oldest' : 'newest'}
                options={[{ id: 'newest', label: 'Newest first' }, { id: 'oldest', label: 'Oldest first' }]}
                onChange={(v) => change({ oldest: v === 'oldest' })}
              />
              {filtered && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={() => {
                    setSearch('')
                    setRefId('')
                    setFilters(blank(ALL))
                    setPage(1)
                  }}
                >
                  Clear filters
                </Button>
              )}
            </>
          }
        />
        {info.data && !info.data.available && (
          <div className="border-b border-border px-4 py-2">
            <ErrorBox message={`The connection history could not be opened, so nothing is recorded: ${info.data.error}`} />
          </div>
        )}
        {info.data && (info.data.health.dropped > 0 || info.data.health.failed > 0) && (
          <p role="status" className="border-b border-border px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
            {info.data.health.dropped + info.data.health.failed} entries could not be recorded since Nemesis started
            {info.data.health.lastError ? `: ${info.data.health.lastError}` : '.'}
          </p>
        )}
        {filters.serverId && summary.data && (
          <dl aria-label="Server activity" className="flex shrink-0 flex-wrap gap-x-6 gap-y-1 border-b border-border px-4 py-2 text-xs">
            {[
              ['Total sessions', String(summary.data.total)],
              ['Signed in', String(summary.data.successful)],
              ['Failed', String(summary.data.failed)],
              ['Saved', String(summary.data.bookmarked)],
              ['With comments', String(summary.data.withComments)],
              ['Last connected', summary.data.lastConnected ? formatDateTime(summary.data.lastConnected) : 'Never'],
              ['Last user', summary.data.lastUser ? `${summary.data.lastUser} as ${summary.data.lastRemoteUser}` : '—'],
              ...(summary.data.references.length > 0 ? [['Latest references', summary.data.references.join(', ')]] : []),
            ].map(([term, value]) => (
              <div key={term} className="flex gap-1.5">
                <dt className="text-muted-foreground">{term}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {sessions.error && (
          <div className="border-b border-border px-4 py-2">
            <ErrorBox message={sessions.error} />
          </div>
        )}
        <SessionsTable rows={rows} now={now} selected={selected} onSelect={setSelected} onBookmark={bookmark} loading={sessions.loading && !sessions.data} filtered={filtered} />
        <footer className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
          <span className="mr-auto">
            {total > 0 && `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
          </span>
          <OptionSelect
            size="sm"
            label="Page size"
            value={String(pageSize)}
            options={PAGE_SIZES.map((n) => ({ id: String(n), label: `${n} per page` }))}
            onChange={(v) => {
              setPageSize(Number(v))
              setPage(1)
            }}
          />
          <Button size="icon" variant="ghost" className="size-6" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft className="size-3.5" />
          </Button>
          <span className="tabular-nums">
            Page {page} of {pages}
          </span>
          <Button size="icon" variant="ghost" className="size-6" aria-label="Next page" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            <ChevronRight className="size-3.5" />
          </Button>
        </footer>
      </div>
      {settings && <RetentionDialog revision={revision} onClose={() => setSettings(false)} />}
      {selected && (
        <SessionDetail
          detail={detail.data && detail.data.session.id === selected ? detail.data : null}
          error={detail.error}
          loading={detail.loading}
          now={now}
          onBookmark={(on) => bookmark(selected, on)}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}

const COLUMNS = ['Date', 'Time', 'User', 'Remote User', 'Host', 'Remote Address', 'Source IP', 'Duration', 'Status', 'Type', 'Reference', 'Saved', 'Comments']

function SessionsTable({
  rows,
  now,
  selected,
  onSelect,
  onBookmark,
  loading,
  filtered,
}: {
  rows: AuditRow[]
  now: number
  selected: string | null
  onSelect: (id: string) => void
  onBookmark: (id: string, on: boolean) => void
  loading: boolean
  filtered: boolean
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table aria-label="Connection history" className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-background">
          <tr className="border-b border-border">
            {COLUMNS.map((c) => (
              <th key={c} className="px-3 py-2 text-left align-middle text-xs font-medium tracking-wide whitespace-nowrap text-muted-foreground">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={COLUMNS.length} className="px-3 py-8 text-center text-sm text-muted-foreground">
                {loading ? 'Loading…' : filtered ? 'No session matches the filters.' : 'No SSH session has been recorded yet.'}
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr
              key={row.id}
              tabIndex={0}
              aria-selected={selected === row.id}
              onClick={() => onSelect(row.id)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault()
                  onSelect(row.id)
                }
              }}
              className={cn(
                'cursor-pointer border-b border-border text-xs whitespace-nowrap outline-none transition-colors last:border-b-0 select-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                selected === row.id && 'bg-accent text-accent-foreground outline-1 -outline-offset-1 outline-primary/40',
              )}
            >
              <td className="px-3 py-1.5" title={formatDateTime(row.startedAt)}>
                {formatDate(row.startedAt)}
              </td>
              <td className="px-3 py-1.5 font-mono tabular-nums">{timeSpan(row)}</td>
              <td className="px-3 py-1.5">{row.user || '—'}</td>
              <td className="px-3 py-1.5 font-mono">{row.remoteUser}</td>
              <td className="px-3 py-1.5">
                <span className="font-medium">{row.serverName}</span>
                {row.environment === 'production' && (
                  <span className="ml-1.5 rounded bg-destructive/15 px-1 py-px text-[10px] font-medium text-destructive">{label(ENV_LABEL, row.environment)}</span>
                )}
              </td>
              <td className="px-3 py-1.5 font-mono">
                {row.host}
                {row.port !== 22 && <span className="text-muted-foreground">:{row.port}</span>}
              </td>
              <td className="px-3 py-1.5 font-mono">{row.sourceIp || '—'}</td>
              <td className="px-3 py-1.5 tabular-nums">{row.status === 'failed' && !row.connectedAt ? '—' : formatDuration(liveSeconds(row, now))}</td>
              <td className={cn('px-3 py-1.5', STATUS_TEXT[row.status])} title={row.endReason || undefined}>
                {label(STATUS_LABEL, row.status)}
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">{label(TYPE_LABEL, row.type)}</td>
              <td className="max-w-48 truncate px-3 py-1.5 font-mono" title={row.references.join(', ') || undefined}>
                {row.references.length > 0 ? row.references.join(', ') : <span className="text-muted-foreground">—</span>}
              </td>
              <td className="px-3 py-1.5">
                <button
                  type="button"
                  aria-label={row.bookmarked ? `Remove the bookmark of ${row.serverName}` : `Bookmark the session on ${row.serverName}`}
                  aria-pressed={row.bookmarked}
                  title={row.bookmarked ? 'Remove bookmark' : 'Bookmark'}
                  onClick={(e) => {
                    e.stopPropagation()
                    onBookmark(row.id, !row.bookmarked)
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {row.bookmarked ? <BookmarkCheck className="size-3.5 text-primary" /> : <Bookmark className="size-3.5" />}
                </button>
              </td>
              <td className="px-3 py-1.5">
                {row.comments > 0 && (
                  <span
                    className="inline-flex items-center gap-0.5 text-muted-foreground"
                    aria-label={`${row.comments} comment${row.comments === 1 ? '' : 's'}`}
                    title={`${row.comments} comment${row.comments === 1 ? '' : 's'}`}
                  >
                    <MessageSquare className="size-3" />
                    {row.comments}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
