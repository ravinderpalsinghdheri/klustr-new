import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Section } from '@/features/_shared/DetailPrimitives'
import { useServersStore } from '@/store/servers'
import { useUIStore } from '@/store/ui'
import { serverForNode, updateCount } from './health'
import { HealthLabel } from './parts'

// The machine behind a node, when it is also saved as a server.
export function NodeServerSection({ contextName, node, ip }: { contextName: string | null; node: string; ip: string }) {
  const server = useServersStore((s) => serverForNode(s.servers, contextName ?? '', node, ip))
  const status = useServersStore((s) => (server ? s.status[server.id] : undefined))
  const updates = useServersStore((s) => (server ? s.updates[server.id] : undefined))
  const id = server?.id
  useEffect(() => {
    if (id) void useServersStore.getState().check(id)
  }, [id])
  if (!server) return null
  return (
    <Section title="Server">
      <Field label="Status">
        <HealthLabel status={status} detailed />
      </Field>
      {updates?.data && <Field label="Updates waiting">{updateCount(updates)}</Field>}
      <Button
        size="sm"
        className="mt-2"
        onClick={() => {
          const servers = useServersStore.getState()
          servers.setView('all')
          servers.select(server.id)
          useUIStore.getState().setWorkspace('servers')
        }}
      >
        Open server
      </Button>
    </Section>
  )
}
