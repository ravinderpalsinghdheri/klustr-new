import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { api, type ContextInfo } from '@/lib/api'
import { useNamespaceFavorites } from '@/store/namespaceFavorites'
import { useTerminalStore } from '@/store/terminals'
import { useActiveContexts, useUIStore } from '@/store/ui'
import { ClusterFields, type ClusterFieldValues } from './ClusterFields'
import { reachabilityLabel } from './connection'
import { ConnectionTest } from './ConnectionTest'
import { ErrorBox } from './ErrorBox'
import { KubeconfigPicker, type KubeconfigChoice } from './KubeconfigPicker'

export function EditClusterDialog({
  context,
  onTested,
  onClose,
}: {
  context: ContextInfo
  onTested?: () => void
  onClose: () => void
}) {
  const isActive = useActiveContexts().includes(context.name)
  const detailDirty = useUIStore((s) => s.detailDirty)
  const [fields, setFields] = useState<ClusterFieldValues>(() => ({
    contextName: context.name,
    tags: useUIStore.getState().contextTags[context.name] ?? [],
  }))
  const [replacing, setReplacing] = useState(false)
  const [choice, setChoice] = useState<KubeconfigChoice | null>(null)
  const [choiceCount, setChoiceCount] = useState(0)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const newName = fields.contextName.trim()

  const save = useMutation({
    mutationFn: async () => {
      if (choice) await api.replaceKubeconfig(context.name, choice.source, choice.context.name)
      if (newName === context.name) {
        if (choice) useUIStore.getState().reconnectContext(context.name)
      } else {
        try {
          await api.renameContext(context.name, newName)
        } catch (err) {
          // The replacement is in place and has stopped the old sessions.
          if (choice) useUIStore.getState().reconnectContext(context.name)
          throw err
        }
        useUIStore.getState().renameContext(context.name, newName)
        useNamespaceFavorites.getState().rename(context.name, newName)
        useTerminalStore.getState().renameContext(context.name, newName)
      }
      useUIStore.getState().setContextTags(newName, fields.tags)
    },
    onSuccess: onClose,
  })

  const remove = useMutation({
    mutationFn: () => api.removeCluster(context.name),
    onSuccess: () => {
      if (!context.replaces) {
        useUIStore.getState().forgetContext(context.name)
        useNamespaceFavorites.getState().clear(context.name)
      } else if (context.replaces !== context.name) {
        useUIStore.getState().renameContext(context.name, context.replaces)
        useNamespaceFavorites.getState().rename(context.name, context.replaces)
      }
      toast.success(`Removed ${context.name}`)
      onClose()
    },
  })

  const pending = save.isPending || remove.isPending
  const error = save.error ?? remove.error
  const editingYaml = isActive && detailDirty
  const own = !context.added || context.replaces !== ''
  const note = editingYaml
    ? 'Save or discard your open YAML changes to rename this context or replace its kubeconfig.'
    : [
        own && 'Changes stay in Infrastructure; your own kubeconfig file is not modified.',
        isActive &&
          'Renaming or replacing reconnects the cluster: its port-forwards close and its shells restart.',
        isActive && context.added && 'Disconnect to remove the cluster.',
      ]
        .filter(Boolean)
        .join(' ')

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Cluster details</DialogTitle>
            <DialogDescription>
              {!context.added
                ? 'From your own kubeconfig.'
                : context.replaces
                  ? 'From your own kubeconfig, changed in Infrastructure.'
                  : 'Added in Infrastructure.'}
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 flex max-h-[65vh] min-w-0 flex-col gap-4 overflow-y-auto px-4 py-1">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <Detail label="API server" value={context.server} />
              <Detail label="Cluster entry" value={context.cluster} />
              <Detail label="User entry" value={context.user} />
              <Detail label="Namespace" value={context.namespace || 'default'} />
            </dl>
            <ClusterFields
              value={fields}
              onChange={(next) => {
                setFields(next)
                if (save.error) save.reset()
              }}
              contextNameLocked={editingYaml}
              contextNameNote={note}
              disabled={pending}
            />
            {replacing ? (
              <section
                aria-label="Replace kubeconfig"
                className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
              >
                <KubeconfigPicker
                  replacing={context.name}
                  disabled={pending}
                  onChange={(next) => {
                    setChoice(next)
                    setChoiceCount((n) => n + 1)
                    save.reset()
                  }}
                />
              </section>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setReplacing(true)}
                disabled={pending || editingYaml}
              >
                Replace Kubeconfig
              </Button>
            )}
            <ConnectionTest
              key={choiceCount}
              test={() =>
                choice
                  ? api.testKubeconfigReachability(choice.source, choice.context.name)
                  : api.testReachability(context.name)
              }
              labelFor={reachabilityLabel}
              onResult={() => !choice && onTested?.()}
              disabled={pending}
            />
          </div>
          {error && <ErrorBox message={String(error)} />}
          <DialogFooter>
            {context.added && !isActive && (
              <Button
                variant="ghost"
                className="text-destructive hover:text-destructive sm:mr-auto"
                onClick={() => setConfirmingRemove(true)}
                disabled={pending}
              >
                <Trash2 />
                Remove
              </Button>
            )}
            <Button variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button onClick={() => save.mutate()} disabled={pending || !newName || (replacing && !choice)}>
              {save.isPending && <Spinner />}
              {save.isPending && choice ? 'Checking connection…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmingRemove} onOpenChange={setConfirmingRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {context.name} from Infrastructure?</AlertDialogTitle>
            <AlertDialogDescription>
              {context.replaces
                ? `Infrastructure drops its changes, and "${context.replaces}" from your own kubeconfig shows again. The cluster and your file are not affected.`
                : 'Infrastructure deletes its copy of the kubeconfig. The cluster and the original file are not affected.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all font-mono">{value}</dd>
    </>
  )
}
