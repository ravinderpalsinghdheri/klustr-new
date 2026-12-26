import { AppWindow } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/store/ui'
import { shellApi } from './api'

export function DedicatedShellButton() {
  const readOnly = useUIStore((s) => s.globalReadOnly)
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground"
      title={readOnly ? 'Off in read-only mode: a shell can change anything' : 'Open an SSH terminal in its own window'}
      disabled={readOnly}
      onClick={() => {
        shellApi.openWindow().catch((e) => toast.error('Dedicated Shell did not open', { description: String(e) }))
      }}
    >
      <AppWindow />
      <span className="text-xs">Dedicated Shell</span>
    </Button>
  )
}
