import { useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export function FormDialog({
  title, description, action, destructive, disabled, wide, back, onSubmit, onClose, children,
}: {
  title: string
  description: ReactNode
  action: string
  destructive?: boolean
  disabled?: boolean
  // For dialogs that hold more than a few fields: these scroll in a low window.
  wide?: boolean
  // Goes back a step instead of closing.
  back?: () => void
  // An answer of false keeps the dialog open.
  onSubmit: () => Promise<unknown>
  onClose: () => void
  children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    // Forms of a menu inside this one arrive here too.
    if (e.target !== e.currentTarget || busy || disabled) return
    setBusy(true)
    setError(null)
    try {
      if ((await onSubmit()) !== false) return onClose()
    } catch (err) {
      setError(String(err))
    }
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className={wide ? 'sm:max-w-md' : undefined}>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="break-words">{description}</DialogDescription>
          </DialogHeader>
          {wide ? (
            <div className={cn('-mx-4 grid max-h-[calc(100vh-13rem)] min-w-0 content-start gap-4 overflow-y-auto px-4 py-0.5')}>{children}</div>
          ) : (
            children
          )}
          {error && (
            <p role="alert" className="max-h-28 overflow-y-auto text-xs break-words whitespace-pre-line text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError(null)
                ;(back ?? onClose)()
              }}
            >
              {back ? 'Back' : 'Cancel'}
            </Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={busy || disabled}>
              {busy ? 'Working…' : action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
