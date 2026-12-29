import { BadgeCheck, KeyRound, Usb, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { ServersHostKeyInfo, ServersLocalKey } from '@/lib/api'
import { ClipboardSetText } from '@/lib/runtime'
import type { Server } from '@/store/servers'
import { HEALTH_TEXT } from '../health'
import { AUTH_LABELS, fileName, needsSignIn, NO_SIGN_IN } from '../signIn'

export type Credential = ServersLocalKey

export const credentialName = (k: Credential) => k.name || fileName(k.path) || k.comment || 'Key in the SSH agent'

export const CREDENTIAL_ICONS: Record<'hardware' | 'certificate' | 'key', LucideIcon> = { hardware: Usb, certificate: BadgeCheck, key: KeyRound }

export const credentialKind = (k: Credential) => (k.certPath ? `Certificate, ${k.type}` : k.type)

export const usage = (k: Credential) => {
  const n = k.serverIds.length
  return n === 0 ? 'Not used' : `${n} server${n === 1 ? '' : 's'}`
}

const CERT_STATUS: Record<string, string> = {
  valid: 'Valid', expired: 'Expired', 'not-yet-valid': 'Not valid yet', mismatch: 'Wrong private key', unreadable: 'File not readable',
}
export const certStatus = (status: string) => ({
  text: CERT_STATUS[status] ?? status,
  tone: status === 'valid' ? HEALTH_TEXT.online : HEALTH_TEXT.offline,
})

// What keeps a credential from working, or is worth a second look.
export function credentialNote(k: Credential): { text: string; tone: string } | null {
  if (k.missing) return { text: 'File not found', tone: HEALTH_TEXT.offline }
  if (k.certificate && k.certificate.status !== 'valid') return certStatus(k.certificate.status)
  if (k.exposed) return { text: 'Readable by others', tone: HEALTH_TEXT.warning }
  if (k.bits > 0 && k.bits < 2048) return { text: `Only ${k.bits} bits`, tone: HEALTH_TEXT.warning }
  return null
}

export const signsInWith = (server: Server, credentials: Credential[]) => {
  if (server.auth !== 'key') return AUTH_LABELS[server.auth] ?? server.auth
  if (needsSignIn(server)) return NO_SIGN_IN
  const own = credentials.find((k) => k.serverIds.includes(server.id))
  return own ? credentialName(own) : fileName(server.certPath || server.keyPath)
}

export const HOST_KEY_STATUS: Record<string, { text: string; tone: string }> = {
  verified: { text: 'Verified', tone: HEALTH_TEXT.online },
  'on-record': { text: 'Saved, not checked yet', tone: 'text-muted-foreground' },
  none: { text: 'Not verified', tone: 'text-muted-foreground' },
  changed: { text: 'Changed', tone: HEALTH_TEXT.offline },
}

// The key the server showed last, or else the first one on record.
export const shownHostKey = (h: ServersHostKeyInfo | undefined) => (h?.status === 'changed' ? h.offered : h?.keys[0])

const has = (query: string, ...values: string[]) => values.some((v) => v.toLowerCase().includes(query))

const serverMatches = (query: string, s: Server) => has(query, s.name, s.host, s.user)

export function filterCredentials(credentials: Credential[], servers: Server[], text: string): Credential[] {
  const query = text.trim().toLowerCase()
  if (!query) return credentials
  const found = new Set(servers.filter((s) => serverMatches(query, s)).map((s) => s.id))
  return credentials.filter((k) => credentialMatches(query, k) || k.serverIds.some((id) => found.has(id)))
}

const credentialMatches = (query: string, k: Credential) => has(query, credentialName(k), k.type, k.path, k.certPath, k.fingerprint)

// The servers of one credential, or all without one. A search for the
// credential itself hides none of them.
export function filterServers(servers: Server[], credential: Credential | null, text: string): Server[] {
  const query = text.trim().toLowerCase()
  const own = credential ? servers.filter((s) => credential.serverIds.includes(s.id)) : servers
  return !query || (credential && credentialMatches(query, credential)) ? own : own.filter((s) => serverMatches(query, s))
}

export const copyPublicKey = (k: Credential) =>
  ClipboardSetText(k.publicKey)
    .then(() => toast.success('Copied the public key'))
    .catch((e) => toast.error('Could not copy', { description: String(e) }))
