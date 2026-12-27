import type { Instance } from './api'
import { readUri } from './mongoUri'

// What keeps a step from being complete, or ''.
export function missing(step: number, i: Instance, byUri = false): string {
  if (step === 0) {
    if (i.route === 'kubernetes') return i.kubeContext && i.kubeNamespace && i.kubeService ? '' : 'Choose the Kubernetes Service of the database.'
    if (byUri) {
      const uri = readUri(i.uri)
      if (!uri) return 'Enter a URI that starts with mongodb:// or mongodb+srv://.'
      if (uri.hosts.length === 0) return 'The URI has no host name.'
      if (uri.kind === 'srv' && uri.hosts.length > 1) return 'A mongodb+srv URI takes exactly one host name.'
      if (uri.kind === 'srv' && uri.hosts[0].includes(':')) return 'A mongodb+srv URI takes no port. DNS tells the ports.'
    } else if (!i.host.trim()) return 'Enter a host name or IP address.'
    if (i.route === 'ssh' && !i.serverId) return 'Choose the SSH server to go through.'
  }
  if (step === 0 && i.engine === 'mongodb' && !(i.timeoutSeconds >= 0 && i.timeoutSeconds <= 60)) return 'The connection timeout must be between 1 and 60 seconds.'
  if (step <= 1 && !byUri && !(i.port >= 1 && i.port <= 65535)) return 'The port must be between 1 and 65535.'
  if (step === 1 && !i.user.trim() && ['postgresql', 'mysql', 'mariadb'].includes(i.engine)) return 'Enter the user to sign in as.'
  if (step === 2) {
    if (i.hostSource === 'server' && !i.serverId) return 'Choose the server the database runs on.'
    if (i.hostSource === 'prometheus' && !(i.prometheusUrl.trim() && i.prometheusInstance.trim())) return 'Enter the Prometheus address and instance.'
    if (!(i.intervalSeconds >= 5 && i.intervalSeconds <= 3600)) return 'The interval must be between 5 and 3600 seconds.'
    if (i.backupSource === 'folder' && !i.backupPath.startsWith('/')) return 'Enter the full path of the backup folder.'
    if (i.backupSource !== 'none' && !['server', 'local'].includes(i.hostSource)) return 'Watching backups needs a server or this computer as the source of the figures.'
  }
  return ''
}
