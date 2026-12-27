import { create } from 'zustand'
import { EventsOn } from '@/lib/runtime'
import { centerApi } from './api'

// Whether the Dedicated FTP/SFTP window is open, as the main window sees it.
export const useCenterOpen = create<{ open: boolean }>(() => ({ open: false }))

const KEY = 'klustr.transfers.open'

// Follows the window, and opens it again when it was open as the app was closed:
// a main window that is gone no longer hears that the other one closed.
export function followCenter(): () => void {
  const stop = EventsOn('transfers:window', (open: boolean) => {
    useCenterOpen.setState({ open })
    localStorage.setItem(KEY, String(open))
  })
  const wasOpen = localStorage.getItem(KEY) === 'true'
  void centerApi
    .isOpen()
    .then((open) => {
      if (open) useCenterOpen.setState({ open })
      else if (wasOpen) return centerApi.openWindow()
    })
    .catch(console.error)
  return stop
}
