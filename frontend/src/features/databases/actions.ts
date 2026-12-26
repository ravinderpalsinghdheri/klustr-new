import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useDatabasesStore } from '@/store/databases'
import { toCSV } from './format'

export function attempt(what: string, run: Promise<unknown>, done?: string) {
  return run
    .then(() => {
      if (done) toast.success(done)
      return useDatabasesStore.getState().load()
    })
    .catch((e) => {
      toast.error(what, { description: String(e) })
    })
}

export function exportCSV(name: string, rows: (string | number | null)[][]) {
  return api
    .saveTextFile(name, toCSV(rows))
    .then((path) => {
      if (path) toast.success('Exported', { description: path })
    })
    .catch((e) => {
      toast.error('Could not export', { description: String(e) })
    })
}
