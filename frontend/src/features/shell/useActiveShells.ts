import { useEffect, useState } from 'react'
import { EventsOn } from '@/lib/runtime'
import { shellApi } from './api'

// How many sessions of the Dedicated Shell windows are connected right now.
export function useActiveShells(): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    // An event is newer than the answer to a question asked before it.
    let told = false
    const stop = EventsOn('shell:active', (n: number) => {
      told = true
      setCount(n)
    })
    shellApi
      .countActiveSessions()
      .then((n) => {
        if (!told) setCount(n)
      })
      .catch(() => {})
    return () => {
      told = true
      stop()
    }
  }, [])
  return count
}
