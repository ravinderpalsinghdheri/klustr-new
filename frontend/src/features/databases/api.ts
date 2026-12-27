import * as bindings from '@/lib/wails/bindings/klustr/app/databases'
import { call } from '@/lib/wailsCall'
import type { DatabasesColumn } from '@/lib/api'

export type {
  DatabasesAlert as Alert,
  DatabasesBackup as Backup,
  DatabasesCheck as Check,
  DatabasesCluster as Cluster,
  DatabasesClusterNode as ClusterNode,
  DatabasesFilesystem as Filesystem,
  DatabasesInstance as Instance,
  DatabasesLog as Log,
  DatabasesReportRow as ReportRow,
  DatabasesRule as Rule,
  DatabasesSeries as Series,
  DatabasesStatus as Status,
  DatabasesTestResult as TestResult,
} from '@/lib/api'

// Written out, as the cells can hold anything.
export type Table = { title: string; columns: DatabasesColumn[]; rows: (unknown[] | null)[]; note: string }

export const dbApi = {
  overview: call(bindings.Overview),
  clusters: call(bindings.Clusters),
  save: call(bindings.SaveDatabase),
  remove: call(bindings.RemoveDatabase),
  test: call(bindings.TestDatabase),
  refresh: call(bindings.RefreshDatabase),
  section: call(bindings.DatabaseSection) as unknown as (id: string, name: string) => Promise<Table[]>,
  logs: call(bindings.DatabaseLogs),
  history: call(bindings.DatabaseHistory),
  report: call(bindings.DatabaseReport),
  acknowledge: call(bindings.AcknowledgeDatabaseAlert),
  resolve: call(bindings.ResolveDatabaseAlert),
  mute: call(bindings.MuteDatabaseAlert),
  saveRule: call(bindings.SaveDatabaseRule),
  removeRule: call(bindings.RemoveDatabaseRule),
  findServices: call(bindings.FindDatabaseServices),
}
