import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useServersStore, type Server } from '@/store/servers'
import { groupNames, UNGROUPED } from './groups'
import { shownReading } from './health'
import { HealthLabel } from './parts'

// Entries that seem to be one machine, next to each other. It changes nothing.
export function CompareDialog({ servers, onClose }: { servers: Server[]; onClose: () => void }) {
  const status = useServersStore((s) => s.status)
  const lastGood = useServersStore((s) => s.lastGood)
  const groups = useServersStore((s) => s.groups)
  const readings = servers.map((s) => shownReading(status[s.id], lastGood[s.id]).reading)
  const machines = readings.map((r) => r?.machineId ?? '')
  const verdict = machines.some((m) => !m)
    ? 'Not every one of them has been read, so it is not certain that they are one machine.'
    : new Set(machines).size === 1
      ? 'They are one machine. The totals count it once.'
      : 'They are different machines.'
  const rows = [
    { label: 'Status', cell: (i: number) => <HealthLabel status={status[servers[i].id]} /> },
    { label: 'Address', cell: (i: number) => servers[i].host },
    { label: 'SSH port', cell: (i: number) => servers[i].port },
    { label: 'User', cell: (i: number) => servers[i].user },
    { label: 'Host name', cell: (i: number) => readings[i]?.hostname || '–' },
    { label: 'OS', cell: (i: number) => readings[i]?.os || '–' },
    { label: 'Group', cell: (i: number) => groupNames(groups, servers[i].id) || UNGROUPED },
    { label: 'Tags', cell: (i: number) => servers[i].tags.join(', ') || '–' },
  ]
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Compare servers</DialogTitle>
          <DialogDescription>{verdict} Nothing is changed here. To keep only one, remove the other from the list in its details.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto rounded-md border border-border">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-left">
                <td className="px-3 py-2" />
                {servers.map((s) => (
                  <th key={s.id} scope="col" className="px-3 py-2 font-medium break-all">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ label, cell }) => (
                <tr key={label} className="border-b border-border">
                  <th scope="row" className="px-3 py-2 text-left font-normal whitespace-nowrap text-muted-foreground">
                    {label}
                  </th>
                  {servers.map((s, i) => (
                    <td key={s.id} className="px-3 py-2 break-all">
                      {cell(i)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <td />
                {servers.map((s) => (
                  <td key={s.id} className="px-3 py-2">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Details: ${s.name}`}
                      onClick={() => {
                        useServersStore.getState().select(s.id)
                        onClose()
                      }}
                    >
                      Details
                    </Button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  )
}
