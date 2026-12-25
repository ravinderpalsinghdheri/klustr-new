import { useCallback } from 'react'
import { useTerminalStore } from '@/store/terminals'

// Drag handler for the top edge of a terminal drawer.
export function useDrawerResize() {
  return useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const { drawerHeight, setDrawerHeightLive, persistDrawerHeight } = useTerminalStore.getState()
    const startY = e.clientY
    // In-memory only during the drag; persist once on mouseup.
    const onMove = (ev: MouseEvent) => setDrawerHeightLive(drawerHeight + startY - ev.clientY)
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      persistDrawerHeight()
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])
}
