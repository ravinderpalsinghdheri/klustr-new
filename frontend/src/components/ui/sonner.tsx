import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { Spinner } from '@/components/ui/spinner'
import { useThemeMode } from '@/features/_shared/useThemeMode'

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useThemeMode()

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      closeButton
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Spinner size="lg" muted={false} />,
        close: <XIcon className="size-3.5" />,
      }}
      // Sonner hangs the button on the corner, in styles outside any layer.
      toastOptions={{
        closeButtonAriaLabel: 'Dismiss notification',
        classNames: {
          toast: 'has-data-close-button:pr-10!',
          closeButton:
            'top-1/2! right-3! left-auto! transform-none! -translate-y-1/2 rounded-md! border-0! bg-transparent! text-muted-foreground! hover:bg-foreground/10! hover:text-foreground!',
        },
      }}
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
