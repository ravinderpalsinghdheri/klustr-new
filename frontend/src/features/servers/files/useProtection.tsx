import { useState } from 'react'
import { protectedName } from '@/store/protectedServers'
import { useServersStore } from '@/store/servers'
import { TypeName } from './Protection'

// What a dialog that replaces or deletes adds on a protected server: a field,
// and whether the name in it is right.
export function useProtection(place: string): { passed: boolean; field: React.ReactNode } {
  const [typed, setTyped] = useState('')
  const name = useServersStore((s) => protectedName(s.servers, place))
  if (name === null) return { passed: true, field: null }
  return { passed: typed === name, field: <TypeName name={name} value={typed} onChange={setTyped} /> }
}
