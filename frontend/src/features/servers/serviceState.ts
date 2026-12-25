export const SERVICE_STATE: Record<string, { label: string; className: string }> = {
  running: { label: 'Running', className: 'text-emerald-600 dark:text-emerald-400' },
  // A one-shot service that did its work is not stopped, and not running.
  exited: { label: 'Finished', className: 'text-muted-foreground' },
  stopped: { label: 'Stopped', className: 'text-muted-foreground' },
  failed: { label: 'Failed', className: 'text-destructive' },
  changing: { label: 'Changing', className: 'text-amber-600 dark:text-amber-400' },
}
