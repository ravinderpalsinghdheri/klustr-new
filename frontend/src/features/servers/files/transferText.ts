import { toast } from 'sonner'
import type { Transfer } from '@/store/serverFiles'
import { plural } from './fileInfo'

const what = ({ request }: Transfer) => (request.names.length === 1 ? request.names[0] : plural(request.names.length))

export function transferTitle(t: Transfer): string {
  if (t.kind === 'compress') return `Compress ${what(t)} into ${t.request.archive} on ${t.fromName}`
  if (t.kind === 'extract') return `Extract ${what(t)} into ${t.request.archive} on ${t.fromName}`
  return t.kind === 'delete' ? `Delete ${what(t)} on ${t.fromName}` : `${what(t)}: ${t.fromName} to ${t.toName}`
}

// The corner is where the buttons of the transfer list are.
const position = 'bottom-center'

export function announceTransfer(t: Transfer) {
  if (t.state === 'failed') {
    const failed: Record<string, string> = {
      delete: `${what(t)} was not fully deleted`,
      compress: `${t.request.archive} was not made`,
      extract: `${what(t)} was not extracted`,
    }
    toast.error(failed[t.kind] ?? `${what(t)} was not fully copied to ${t.toName}`, {
      description: t.error,
      position,
    })
  }
  if (t.state !== 'succeeded') return
  if (t.kind === 'delete') toast.success(`Deleted ${what(t)} on ${t.fromName}`, { position })
  else {
    const done: Record<string, string> = {
      compress: `Compressed ${what(t)} into ${t.request.archive}`,
      extract: `Extracted ${what(t)} into ${t.request.archive}`,
    }
    toast.success(done[t.kind] ?? `Copied ${what(t)} to ${t.toName}`, {
      description: t.skippedItems > 0 ? (t.kind === 'copy' ? `${plural(t.skippedItems)} skipped` : t.problems[0]) : undefined,
      position,
    })
  }
}
