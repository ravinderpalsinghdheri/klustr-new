import type { ServersLinkEvent as LinkEvent, ServersLinkFailure as LinkFailure } from '@/lib/api'
import type { FileLink } from '@/store/serverFiles'

export type { LinkEvent, LinkFailure }

const UNKNOWN = { label: 'Unknown – Further diagnosis required', advice: 'The error does not prove a reason. Check the SSH log on the server, or use a terminal to sign in and compare.' }

const REASONS: Record<string, { label: string; advice: string }> = {
  network: { label: 'Network unavailable', advice: 'This computer has no way to the server. Check its network cable, Wi-Fi or VPN.' },
  timeout: { label: 'Connection timeout', advice: 'Nothing answered in time. The server may be off, or a firewall drops the connection. Check that it is running and that the port is allowed.' },
  refused: { label: 'Connection refused', advice: 'The server is there, but nothing accepts connections on this port. Check the port and that the service is running.' },
  unreachable: { label: 'SSH server unreachable', advice: 'Check the address and that the server is running, and that this port belongs to its SSH service.' },
  auth: { label: 'Authentication failed', advice: 'Verify the user and the password, or the private key set for this server.' },
  hostkey: { label: 'SSH host key verification failed', advice: 'Do not connect before you know why the key changed. If the server was reinstalled, open its details, forget the old key there and confirm the new one.' },
  sftp: { label: 'SFTP subsystem unavailable', advice: 'The sign-in worked, but the server does not serve files. Check the Subsystem sftp line in its sshd_config.' },
  reset: { label: 'Connection reset by peer', advice: 'The server or a firewall cut the connection. Try again, then check the firewall and the SSH log on the server.' },
  shutdown: { label: 'Server shutdown or reboot', advice: 'Wait until the server has started again, then reconnect.' },
  dns: { label: 'DNS resolution failure', advice: 'The host name was not found. Check its spelling, the DNS server or the VPN.' },
  'too-many': { label: 'Too many connections', advice: 'The server takes no more connections now. Close some of them or wait a few minutes. On the server, MaxStartups in sshd_config sets the limit.' },
}
const FTP: Record<string, { label?: string; advice: string }> = {
  unreachable: { label: 'FTP server unreachable', advice: 'Check the address and that the server is running, and that this port belongs to its FTP service.' },
  auth: { advice: 'Verify the FTP user and password. They can differ from the SSH sign-in.' },
  'too-many': { advice: 'The FTP server takes no more connections now. Close some of them or wait a few minutes.' },
}

export const isKnown = (category: string) => category in REASONS

export function reason(category: string, protocol: string): { label: string; advice: string } {
  const known = REASONS[category] ?? UNKNOWN
  return protocol === 'sftp' ? known : { ...known, ...(category === 'unknown' ? { advice: 'The error does not prove a reason. Check the log of the FTP server.' } : FTP[category]) }
}

export const NOTICES: Record<string, string> = {
  'disk-full': 'Remote disk is full',
  'read-only': 'Remote file system is read-only',
}

export const EVENTS: Record<string, { label: string; tone: 'online' | 'offline' | 'checking' }> = {
  connected: { label: 'Connected', tone: 'online' },
  reconnected: { label: 'Reconnection successful', tone: 'online' },
  disconnected: { label: 'Disconnected', tone: 'checking' },
  lost: { label: 'Connection lost', tone: 'offline' },
  'connect-failed': { label: 'Connection failed', tone: 'offline' },
  'reconnect-failed': { label: 'Reconnection failed', tone: 'offline' },
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

export function linkStatus(link: FileLink | undefined, connecting: boolean): { kind: 'warning' | 'online' | 'offline'; text: string } {
  if (connecting || link?.state === 'connecting') {
    const again = link?.again ? 'Reconnecting…' : 'Connecting…'
    return { kind: 'warning', text: link && link.try > 1 ? `${again} attempt ${link.try} of ${link.tries}` : again }
  }
  if (link?.state === 'connected') return { kind: 'online', text: 'Connected' }
  return { kind: 'offline', text: link?.failure ? 'Connection failed' : 'Disconnected' }
}
