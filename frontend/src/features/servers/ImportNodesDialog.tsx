import { useEffect, useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type NodeInfo } from '@/lib/api'
import { onKubeChange } from '@/lib/events'
import { useActiveContexts, useUIStore } from '@/store/ui'
import { useServersStore } from '@/store/servers'
import { nodeRole, serverForNode } from './health'
import { EMPTY_SIGN_IN, type SignIn } from './signIn'
import { SignInFields } from './SignInFields'

type Row = { key: string; context: string; node: NodeInfo }

export function ImportNodesDialog({ onClose }: { onClose: () => void }) {
  const contexts = useActiveContexts()
  const servers = useServersStore((s) => s.servers)
  const [nodes, setNodes] = useState<Record<string, NodeInfo[]>>({})
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [signIn, setSignIn] = useState<SignIn>(EMPTY_SIGN_IN)

  useEffect(() => {
    let cancelled = false
    const read = (context: string) =>
      api
        .listNodes(context)
        .then((list) => !cancelled && setNodes((prev) => ({ ...prev, [context]: list })))
        .catch(() => {})
    // The first read starts the node watch; the list follows once it has synced.
    const unsubscribe = onKubeChange('Node', (context) => {
      if (contexts.includes(context)) void read(context)
    })
    contexts.forEach((context) => void read(context))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [contexts])

  const rows = useMemo<Row[]>(
    () => contexts.flatMap((context) => (nodes[context] ?? []).map((node) => ({ key: `${context}\n${node.name}`, context, node }))),
    [contexts, nodes],
  )
  const saved = (row: Row) => serverForNode(servers, row.context, row.node.name, row.node.internalIP) !== undefined
  const chosen = rows.filter((row) => picked.has(row.key) && !saved(row))

  const add = useMutation({
    mutationFn: () => {
      const names = new Set(servers.map((s) => s.name.toLowerCase()))
      return api.addServers(
        chosen.map(({ context, node }) => {
          // Two clusters may both have a node of this name.
          const name = names.has(node.name.toLowerCase()) ? `${node.name} (${context})` : node.name
          names.add(name.toLowerCase())
          return {
            id: '',
            name,
            host: node.internalIP || node.name,
            port: Number(signIn.port || 22),
            user: signIn.user,
            auth: signIn.auth,
            keyPath: signIn.keyPath,
            group: context,
            role: nodeRole(node.roles),
            tags: [],
            nodeContext: context,
            nodeName: node.name,
          }
        }),
        signIn.secret,
      )
    },
    onSuccess: async (added) => {
      await useServersStore.getState().load()
      useServersStore.getState().checkAll()
      toast.success(`Imported ${added.length} node${added.length === 1 ? '' : 's'}`)
      onClose()
    },
  })
  const toggle = (key: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <Dialog open onOpenChange={(open) => !open && !add.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import nodes</DialogTitle>
          <DialogDescription>
            Adds the nodes of a connected cluster as servers. The cluster is only read.
          </DialogDescription>
        </DialogHeader>
        {contexts.length === 0 ? (
          <div className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
            Connect to a cluster first.
            <Button
              variant="outline"
              onClick={() => {
                onClose()
                useUIStore.getState().setWorkspace('cluster')
              }}
            >
              Go to Cluster
            </Button>
          </div>
        ) : (
          <div className="-mx-4 flex max-h-[65vh] min-w-0 flex-col gap-3 overflow-y-auto px-4 py-1">
            <div className="max-h-56 shrink-0 overflow-y-auto rounded-md border border-border">
              {rows.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">No nodes to show yet.</p>}
              {rows.map((row) => (
                <label
                  key={row.key}
                  className="flex cursor-pointer items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0 hover:bg-muted/50"
                >
                  <Checkbox
                    checked={saved(row) || picked.has(row.key)}
                    disabled={saved(row) || add.isPending}
                    onChange={() => toggle(row.key)}
                  />
                  <span className="truncate">{row.node.name}</span>
                  <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
                    {saved(row) ? 'already added' : `${contexts.length > 1 ? `${row.context} · ` : ''}${row.node.internalIP}`}
                  </span>
                </label>
              ))}
            </div>
            <SignInFields value={signIn} onChange={setSignIn} disabled={add.isPending} />
          </div>
        )}
        {add.error && <ErrorBox message={String(add.error)} />}
        {contexts.length > 0 && (
          <DialogFooter>
            <Button variant="ghost" onClick={onClose} disabled={add.isPending}>
              Cancel
            </Button>
            <Button onClick={() => add.mutate()} disabled={add.isPending || chosen.length === 0 || !signIn.user.trim()}>
              {add.isPending && <Spinner />}
              Import{chosen.length > 0 ? ` ${chosen.length}` : ''}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
