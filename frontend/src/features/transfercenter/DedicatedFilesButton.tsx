import { FolderSync } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { centerApi } from './api'
import { useCenterOpen } from './openState'

export function DedicatedFilesButton() {
  const open = useCenterOpen((s) => s.open)
  return (
    <Button
      variant="ghost"
      size="sm"
      className={open ? 'text-primary hover:text-primary' : 'text-muted-foreground'}
      title={open ? 'Bring the file transfer window to the front' : 'Transfer files between this computer and servers, in a window of its own'}
      onClick={() => {
        centerApi.openWindow().catch((e) => toast.error('Dedicated FTP/SFTP did not open', { description: String(e) }))
      }}
    >
      <FolderSync />
      <span className="text-xs">Dedicated FTP/SFTP</span>
    </Button>
  )
}
