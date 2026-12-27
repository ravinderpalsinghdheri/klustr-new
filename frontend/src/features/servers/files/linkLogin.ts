import type { ServersFileLogin as FileLogin } from '@/lib/api'

export type { FileLogin }

export const PROTOCOLS = [
  { id: 'sftp', label: 'SFTP (recommended)', short: 'SFTP', port: 22 },
  { id: 'ftps', label: 'FTPS, explicit TLS', short: 'FTPS', port: 21 },
  { id: 'ftps-implicit', label: 'FTPS, implicit TLS', short: 'FTPS', port: 990 },
  { id: 'ftp', label: 'FTP, not encrypted', short: 'FTP', port: 21 },
]
export const protocolName = (id: string) => PROTOCOLS.find((p) => p.id === id)?.short ?? id

export const linkId = (serverId: string, protocol: string) => `${protocol === 'sftp' ? 'sftp' : 'ftp'}:${serverId}`

type Server = { id: string; host: string; port: number; user: string }

export const standardLogin = (server: Server, protocol: string): FileLogin => ({
  serverId: server.id,
  protocol,
  host: server.host,
  port: protocol === 'sftp' ? server.port : (PROTOCOLS.find((p) => p.id === protocol)?.port ?? 21),
  user: server.user,
  certificate: '',
})

// How each server was reached last. A password is never part of it.
const KEY = 'klustr-file-logins'

function readAll(): Record<string, FileLogin> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return saved && typeof saved === 'object' ? (saved as Record<string, FileLogin>) : {}
  } catch {
    return {}
  }
}

export function savedLogin(server: Server): FileLogin {
  const saved = readAll()[server.id]
  const known = saved && PROTOCOLS.some((p) => p.id === saved.protocol) && typeof saved.port === 'number'
  if (!known) return standardLogin(server, 'sftp')
  // SFTP follows the server when that is edited.
  return { ...standardLogin(server, saved.protocol), ...saved, ...(saved.protocol === 'sftp' && { host: server.host, user: server.user }) }
}

export function saveLogin(login: FileLogin, server: Server) {
  const all = readAll()
  const { serverId, protocol, host, port, user, certificate } = login
  // Nothing worth keeping, and a port changed later on the server still counts.
  if (protocol === 'sftp' && port === server.port) delete all[serverId]
  else all[serverId] = { serverId, protocol, host, port, user, certificate }
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    // It is asked again next time.
  }
}
