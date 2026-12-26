import type { Instance } from './api'

// What keeps a step from being complete, or ''.
export function missing(step: number, i: Instance): string {
  if (step === 0) {
    if (i.route === 'kubernetes') return i.kubeContext && i.kubeNamespace && i.kubeService ? '' : 'Choose the Kubernetes Service of the database.'
    if (!i.host.trim()) return 'Enter a host name or IP address.'
    if (i.route === 'ssh' && !i.serverId) return 'Choose the SSH server to go through.'
  }
  if (step <= 1 && !(i.port >= 1 && i.port <= 65535)) return 'The port must be between 1 and 65535.'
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
