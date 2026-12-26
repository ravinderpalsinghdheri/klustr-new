import { createRoot } from 'react-dom/client'
import './style.css'
import { ErrorBoundary } from '@/features/_shared/ErrorBoundary'
import { ErrorRecovery } from '@/features/_shared/ErrorRecovery'
import { shellApi } from '@/features/shell/api'
import { ShellApp } from '@/features/shell/ShellApp'

// The page of a Dedicated Shell window. It loads neither the cluster side nor
// the Servers workspace.
const root = createRoot(document.getElementById('root')!)

void shellApi.startWindow().catch(console.error).finally(() =>
  root.render(
    <ErrorBoundary
      fallback={({ error, componentStack, reset }) => (
        <ErrorRecovery
          title="Dedicated Shell encountered an unexpected error"
          description="You can try rendering it again. Reloading ends the sessions of this window."
          error={error}
          componentStack={componentStack}
          onRetry={reset}
          onReload={() => window.location.reload()}
          fullscreen
        />
      )}
    >
      <ShellApp />
    </ErrorBoundary>,
  ),
)
