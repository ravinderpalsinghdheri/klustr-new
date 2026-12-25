import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { ConnectionResult } from '@/lib/api'
import { connectionLabel, type ConnectionLabel } from './connection'

export function ConnectionTest({
  test,
  labelFor = connectionLabel,
  onResult,
  disabled,
}: {
  test: () => Promise<ConnectionResult>
  labelFor?: (result: ConnectionResult) => ConnectionLabel
  onResult?: (result: ConnectionResult) => void
  disabled?: boolean
}) {
  const run = useMutation({ mutationFn: test, onSuccess: onResult })
  const result = run.data
  const label = result && labelFor(result)
  return (
    <div className="flex items-start gap-2 text-xs">
      <Button
        variant="outline"
        size="sm"
        onClick={() => run.mutate()}
        disabled={disabled || run.isPending}
      >
        {run.isPending && <Spinner />}
        {run.isPending ? 'Testing…' : 'Test connection'}
      </Button>
      <div role="status" className="min-w-0 flex-1 break-words pt-1.5">
        {result && label && (
          <>
            <span className={`font-medium ${label.textClass}`}>{label.text}</span>
            {result.version && <> · Kubernetes {result.version}</>}
            <div className="text-muted-foreground">{result.message}</div>
            {result.detail && (
              <div className="mt-1 max-h-20 overflow-y-auto font-mono text-[11px] text-muted-foreground">
                {result.detail}
              </div>
            )}
          </>
        )}
        {run.error && <span className="text-destructive">{String(run.error)}</span>}
      </div>
    </div>
  )
}
