import { useState } from 'react'
import { useDatabasesStore } from '@/store/databases'

export function useInstanceChoice() {
  const instances = useDatabasesStore((s) => s.instances)
  const status = useDatabasesStore((s) => s.status)
  const [chosen, setChosen] = useState('')
  const instance = instances.find((i) => i.id === chosen) ?? instances.find((i) => status[i.id]?.state === 'online') ?? instances[0]
  return [instance, setChosen] as const
}
