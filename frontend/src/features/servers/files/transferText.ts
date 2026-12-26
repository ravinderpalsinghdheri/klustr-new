import { toast } from 'sonner'
import type { Transfer } from '@/store/serverFiles'
import { plural } from './fileInfo'

const what = ({ request }: Transfer) => (request.names.length === 1 ? request.names[0] : plural(request.names.length))

export function transferTitle(t: Transfer): string {
  return t.kind === 'delete' ? `Delete ${what(t)} on ${t.fromName}` : `${what(t)}: ${t.fromName} to ${t.toName}`
}

// The corner is where the buttons of the transfer list are.
const position = 'bottom-center'

export function announceTransfer(t: Transfer) {
  if (t.state === 'failed') {
    toast.error(t.kind === 'delete' ? `${what(t)} was not fully deleted` : `${what(t)} was not fully copied to ${t.toName}`, {
      description: t.error,
      position,
    })
  }
  if (t.state !== 'succeeded') return
  if (t.kind === 'delete') toast.success(`Deleted ${what(t)} on ${t.fromName}`, { position })
  else {
    toast.success(`Copied ${what(t)} to ${t.toName}`, {
      description: t.skippedItems > 0 ? `${plural(t.skippedItems)} skipped` : undefined,
      position,
    })
  }
}
