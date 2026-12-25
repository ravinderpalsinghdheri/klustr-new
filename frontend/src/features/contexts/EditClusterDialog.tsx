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
import { api, type ConnectionResult, type ContextInfo } from '@/lib/api'
import { useNamespaceFavorites } from '@/store/namespaceFavorites'
import { useActiveContexts, useUIStore } from '@/store/ui'
import { ClusterFields, type ClusterFieldValues } from './ClusterFields'
import { ConnectionTest } from './ConnectionTest'
import { useDisplayNameTaken } from './displayName'
import { ErrorBox } from './ErrorBox'
import { KubeconfigPicker, type KubeconfigChoice } from './KubeconfigPicker'

export function EditClusterDialog({
  context,
  contexts,
  onTested,
  onClose,
}: {
  context: ContextInfo
  contexts: ContextInfo[]
  onTested?: (result: ConnectionResult) => void
  onClose: () => void
}) {
  const { contextAliases, contextTags } = useUIStore.getState()
  const isActive = useActiveContexts().includes(context.name)
  const [fields, setFields] = useState<ClusterFieldValues>(() => ({
    displayName: contextAliases[context.name] ?? '',
    contextName: context.name,
    tags: contextTags[context.name] ?? [],
  }))
  const [replacing, setReplacing] = useState(false)
  const [choice, setChoice] = useState<KubeconfigChoice | null>(null)
  const [choiceCount, setChoiceCount] = useState(0)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const displayNameTaken = useDisplayNameTaken(fields.displayName, contexts, context.name)
  const newName = fields.contextName.trim()

  const save = useMutation({
    mutationFn: async () => {
      if (choice) await api.replaceKubeconfig(context.name, choice.source, choice.context.name)
      if (newName !== context.name) {
        await api.renameContext(context.name, newName)
        useUIStore.getState().renameContext(context.name, newName)
        useNamespaceFavorites.getState().rename(context.name, newName)
      }
      const ui = useUIStore.getState()
      ui.setContextAlias(newName, fields.displayName)
      ui.setContextTags(newName, fields.tags)
    },
    onSuccess: onClose,
  })

  const remove = useMutation({
    mutationFn: () => api.removeCluster(context.name),
    onSuccess: () => {
      useUIStore.getState().forgetContext(context.name)
      useNamespaceFavorites.getState().clear(context.name)
      toast.success(`Removed ${label}`)
      onClose()
    },
  })

  const label = contextAliases[context.name] ?? context.name
  const pending = save.isPending || remove.isPending
  const error = save.error ?? remove.error
  const locked = !context.added
    ? 'This context comes from your own kubeconfig, which Klustr does not change. Set a display name instead.'
    : isActive
      ? 'Disconnect from this cluster to rename its context, replace its kubeconfig or remove it.'
      : null

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Cluster details</DialogTitle>
            <DialogDescription>
              {context.added ? 'Added in Klustr.' : 'From your own kubeconfig.'}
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
              contextNameLocked={locked}
              displayNameTaken={displayNameTaken}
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
              context.added &&
              !isActive && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => setReplacing(true)}
                  disabled={pending}
                >
                  Replace kubeconfig…
                </Button>
              )
            )}
            <ConnectionTest
              key={choiceCount}
              test={() =>
                choice
                  ? api.testKubeconfig(choice.source, choice.context.name)
                  : api.testConnection(context.name)
              }
              onResult={(result) => !choice && onTested?.(result)}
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
            <Button onClick={() => save.mutate()} disabled={pending || !newName || displayNameTaken || (replacing && !choice)}>
              {save.isPending && <Spinner />}
              {save.isPending && choice ? 'Checking connection…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmingRemove} onOpenChange={setConfirmingRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {label} from Klustr?</AlertDialogTitle>
            <AlertDialogDescription>
              Klustr deletes its copy of the kubeconfig. The cluster and the original file are not
              affected.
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
