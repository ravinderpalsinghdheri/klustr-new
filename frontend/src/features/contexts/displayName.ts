import type { ContextInfo } from '@/lib/api'
import { useContextLabel } from '@/store/ui'

// Two clusters under one display name could not be told apart in the merged
// tables, where rows can be deleted.
export function useDisplayNameTaken(
  displayName: string,
  contexts: readonly ContextInfo[],
  self?: string,
): boolean {
  const labelOf = useContextLabel()
  const name = displayName.trim()
  return (
    name !== '' &&
    contexts.some((c) => c.name !== self && (c.name === name || labelOf(c.name) === name))
  )
}
