import type { Column } from './table'
import { formatBytes } from '@/features/servers/health'
import { useDatabasesStore } from '@/store/databases'
import type { Backup, Instance } from './api'
import { formatTime, formatUnit } from './format'
import { DataPanel, Empty, NotAvailable, Page, PagedTable, Panel, Problem, Tone } from './parts'

export function BackupState({ backup }: { backup: Backup | undefined }) {
  switch (backup?.state) {
    case 'ok':
      return <Tone tone="good">Successful</Tone>
    case 'failed':
      return <Tone tone="bad" title={backup.problem}>Failed</Tone>
    case 'unknown':
      return <Tone tone="warning" title={backup.problem}>Unknown</Tone>
    default:
      return <NotAvailable why="No backup is set up to be watched. Edit the database to choose one." />
  }
}

const time = (v: string | undefined) => (v ? <span className="whitespace-nowrap tabular-nums">{formatTime(v)}</span> : <NotAvailable />)

export function BackupsView() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const open = useDatabasesStore((s) => s.open)
  const of = (i: Instance) => status[i.id]?.backup
  const last = (i: Instance) => of(i)?.files[0]
  const columns: Column<Instance>[] = [
    { id: 'db', header: 'Database', cell: (i) => <span className="font-medium">{i.name}</span>, sort: (i) => i.name },
    { id: 'name', header: 'Backup Name', cell: (i) => (last(i) ? <span className="font-mono text-xs break-all">{last(i)!.name}</span> : <NotAvailable />) },
    { id: 'type', header: 'Type', cell: (i) => (of(i)?.source ? <span className="whitespace-nowrap">{[of(i)!.source, last(i)?.kind].filter(Boolean).join(', ')}</span> : <NotAvailable />) },
    { id: 'last', header: 'Last Backup', cell: (i) => time(last(i)?.at), sort: (i) => last(i)?.at ?? '' },
    { id: 'duration', header: 'Duration', cell: (i) => (last(i)?.seconds ? formatUnit(last(i)!.seconds, 'seconds') : <NotAvailable />) },
    { id: 'size', header: 'Size', cell: (i) => (last(i)?.bytes ? formatBytes(last(i)!.bytes) : <NotAvailable />), sort: (i) => last(i)?.bytes ?? -1 },
    { id: 'destination', header: 'Destination', cell: (i) => (of(i)?.destination ? <span className="text-xs break-all">{of(i)!.destination}</span> : <NotAvailable />) },
    { id: 'status', header: 'Status', cell: (i) => <BackupState backup={of(i)} />, sort: (i) => of(i)?.state ?? '' },
    { id: 'retention', header: 'Retention', cell: (i) => of(i)?.retention || (of(i)?.files.length ? `${of(i)!.files.length} kept` : <NotAvailable />) },
    { id: 'good', header: 'Last Successful', cell: (i) => time(of(i)?.files.find((f) => !f.problem)?.at) },
  ]
  return (
    <Page>
      <h1 className="sr-only">Backups and recovery</h1>
      <Panel title="Backups">
        <PagedTable label="Backups" columns={columns} rows={instances} rowKey={(i) => i.id} onRowClick={(i) => open(i.id, 'storage')} empty="" />
      </Panel>
      <p className="text-xs text-muted-foreground">
        Existing backups are watched and never changed. “Successful” means the backup exists, is recent and was reported without errors. Only a test restore proves that it can be restored.
      </p>
    </Page>
  )
}

export function BackupPanel({ backup }: { backup: Backup }) {
  if (!backup.state) return null
  if (backup.files.length === 0) {
    return (
      <Panel title="Backups" action={<BackupState backup={backup} />}>
        <Empty>{backup.problem || 'No backups'}</Empty>
      </Panel>
    )
  }
  return (
    <>
      {backup.problem && <Problem>{backup.problem}</Problem>}
      <p className="text-xs break-all text-muted-foreground">Backups in {backup.destination}</p>
      <DataPanel
        table={{
          title: 'Backup files',
          note: '',
          columns: [
            { label: 'Name', kind: 'text' },
            { label: 'Type', kind: 'text' },
            { label: 'Finished', kind: 'time' },
            { label: 'Took', kind: 'seconds' },
            { label: 'Size', kind: 'bytes' },
            { label: 'Problem', kind: 'text' },
          ],
          rows: backup.files.map((f) => [f.name, f.kind, f.at, f.seconds || null, f.bytes || null, f.problem]),
        }}
      />
    </>
  )
}
