import { HEALTH_TEXT } from './health'

export const SERVICE_STATE: Record<string, { label: string; className: string }> = {
  running: { label: 'Running', className: HEALTH_TEXT.online },
  // A one-shot service that did its work is not stopped, and not running.
  exited: { label: 'Finished', className: 'text-muted-foreground' },
  stopped: { label: 'Stopped', className: 'text-muted-foreground' },
  failed: { label: 'Failed', className: HEALTH_TEXT.offline },
  changing: { label: 'Changing', className: HEALTH_TEXT.warning },
}
