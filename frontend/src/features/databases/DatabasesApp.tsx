import { useState } from 'react'
import { Database, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { Spinner } from '@/components/ui/spinner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppVersionLink } from '@/features/_shared/AppVersionLink'
import { ReadOnlyToggle } from '@/features/_shared/ReadOnlyToggle'
import { ThemePicker } from '@/features/_shared/ThemePicker'
import { WorkspaceSwitch } from '@/features/servers/WorkspaceSwitch'
import { DedicatedShellButton } from '@/features/shell/DedicatedShellButton'
import { useDatabasesStore } from '@/store/databases'
import { useUIStore } from '@/store/ui'
import { AlertsView } from './AlertsView'
import { AnalyticsView } from './AnalyticsView'
import { BackupsView } from './BackupsView'
import { ClustersView } from './ClustersView'
import { DatabaseDialog } from './DatabaseDialog'
import { DatabasesSidebar } from './DatabasesSidebar'
import { DetailView } from './DetailView'
import { OverviewView } from './OverviewView'
import { QueriesView } from './QueriesView'
import { ReplicationView } from './ReplicationView'
import { ReportsView } from './ReportsView'
import { DatabaseServersView } from './DatabaseServersView'
import { StorageView } from './StorageView'

export function DatabasesApp() {
  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight">Infrastructure</span>
            <WorkspaceSwitch />
          </div>
          <div className="flex items-center gap-1">
            <DedicatedShellButton />
            <ReadOnlyToggle />
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            <ThemePicker />
          </div>
        </header>
        <div className="flex flex-1 overflow-hidden">
          <DatabasesSidebar />
          <Content />
        </div>
        <DatabasesStatusBar />
        <Toaster position="bottom-right" />
      </div>
    </TooltipProvider>
  )
}

function Content() {
  const view = useDatabasesStore((s) => s.view)
  const detail = useDatabasesStore((s) => s.detail)
  const problem = useDatabasesStore((s) => s.problem)
  const loaded = useDatabasesStore((s) => s.loaded)
  const empty = useDatabasesStore((s) => s.instances.length === 0)
  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {problem && (
        <p role="alert" className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {problem}
        </p>
      )}
      {!loaded ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : detail ? (
        <DetailView key={detail.id} id={detail.id} tab={detail.tab} />
      ) : empty && view !== 'alerts' ? (
        <FirstDatabase />
      ) : (
        <>
          {view === 'overview' && <OverviewView />}
          {view === 'servers' && <DatabaseServersView />}
          {view === 'clusters' && <ClustersView />}
          {view === 'analytics' && <AnalyticsView />}
          {view === 'queries' && <QueriesView />}
          {view === 'replication' && <ReplicationView />}
          {view === 'storage' && <StorageView />}
          {view === 'alerts' && <AlertsView />}
          {view === 'backups' && <BackupsView />}
          {view === 'reports' && <ReportsView />}
        </>
      )}
    </main>
  )
}

function FirstDatabase() {
  const [adding, setAdding] = useState(false)
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <Database aria-hidden className="size-8 text-muted-foreground" />
      <h1 className="text-sm font-medium">No databases yet</h1>
      <p className="max-w-md text-xs text-muted-foreground">
        Add a PostgreSQL, MySQL, MariaDB, ClickHouse, Redis or MongoDB server to monitor it. Monitoring only reads. Nothing is installed or changed on the server.
      </p>
      <Button size="sm" onClick={() => setAdding(true)}>
        <Plus /> Add database
      </Button>
      {adding && <DatabaseDialog instance={null} onClose={() => setAdding(false)} />}
    </div>
  )
}

function DatabasesStatusBar() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const readOnly = useUIStore((s) => s.globalReadOnly)
  const connected = instances.filter((i) => status[i.id]?.state === 'online').length
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-background px-3 text-[10px] text-muted-foreground">
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <Database className="size-3" />
        {connected} of {instances.length} databases connected
      </span>
      {readOnly && <span className="shrink-0 font-mono text-primary">read-only</span>}
      <span className="ml-auto" />
      <AppVersionLink />
    </footer>
  )
}
