import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './style.css'
import { ErrorBoundary } from '@/features/_shared/ErrorBoundary'
import { ErrorRecovery } from '@/features/_shared/ErrorRecovery'
import { followSettings } from '@/features/transfercenter/settings'
import { CenterApp } from '@/features/transfercenter/CenterApp'

// The page of the Dedicated FTP/SFTP window. Its calls are answered with the
// connections and transfers of this window alone.
const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } })

followSettings()
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary
    fallback={({ error, componentStack, reset }) => (
      <ErrorRecovery
        title="Dedicated FTP/SFTP encountered an unexpected error"
        description="You can try rendering it again or reload this window. Running transfers go on."
        error={error}
        componentStack={componentStack}
        onRetry={reset}
        onReload={() => window.location.reload()}
        fullscreen
      />
    )}
  >
    <QueryClientProvider client={queryClient}>
      <CenterApp />
    </QueryClientProvider>
  </ErrorBoundary>,
)
