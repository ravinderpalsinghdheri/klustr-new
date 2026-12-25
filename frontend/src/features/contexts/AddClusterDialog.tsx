import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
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
import { api } from '@/lib/api'
import { useUIStore } from '@/store/ui'
import { ClusterFields, type ClusterFieldValues } from './ClusterFields'
import { ConnectionTest } from './ConnectionTest'
import { ErrorBox } from './ErrorBox'
import { KubeconfigPicker, type KubeconfigChoice } from './KubeconfigPicker'

export function AddClusterDialog({ onClose }: { onClose: () => void }) {
  const setContextTags = useUIStore((s) => s.setContextTags)
  const [choice, setChoice] = useState<KubeconfigChoice | null>(null)
  const [choiceCount, setChoiceCount] = useState(0)
  const [fields, setFields] = useState<ClusterFieldValues>({ contextName: '', tags: [] })

  const add = useMutation({
    mutationFn: ({ source, context }: KubeconfigChoice) =>
      api.addCluster(source, context.name, fields.contextName.trim()),
    onSuccess: ({ contextName, version }) => {
      setContextTags(contextName, fields.tags)
      toast.success(`Added ${contextName}`, { description: `Kubernetes ${version}` })
      onClose()
    },
  })
  const adding = add.isPending

  return (
    // The check cannot be recalled once it runs, so closing waits for it:
    // otherwise a cluster could appear after the user cancelled.
    <Dialog open onOpenChange={(open) => !open && !adding && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add cluster</DialogTitle>
          <DialogDescription>
            Infrastructure keeps its own copy, readable only by you. The original file is not changed.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-4 flex max-h-[65vh] min-w-0 flex-col gap-4 overflow-y-auto px-4 py-1">
          <KubeconfigPicker
            disabled={adding}
            onChange={(next) => {
              setChoice(next)
              setChoiceCount((n) => n + 1)
              setFields((prev) => ({ ...prev, contextName: next?.context.suggestedName ?? '' }))
              add.reset()
            }}
          />
          {choice && (
            <>
              <ClusterFields
                value={fields}
                onChange={(next) => {
                  setFields(next)
                  if (add.error) add.reset()
                }}
                disabled={adding}
              />
              <ConnectionTest
                key={choiceCount}
                test={() => api.testKubeconfig(choice.source, choice.context.name)}
                disabled={adding}
              />
            </>
          )}
        </div>
        {add.error && <ErrorBox message={String(add.error)} />}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={adding}>
            Cancel
          </Button>
          <Button
            onClick={() => choice && add.mutate(choice)}
            disabled={!choice || !fields.contextName.trim() || adding}
          >
            {adding && <Spinner />}
            {adding ? 'Checking connection…' : 'Add Cluster'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
