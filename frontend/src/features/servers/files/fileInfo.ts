import {
  Database, File, FileArchive, FileAudio, FileBraces, FileCode, FileCog, FileImage, FileKey, FileSymlink, FileTerminal,
  FileText, FileVideo, Folder, FolderSymlink, type LucideIcon,
} from 'lucide-react'
import type { FileEntry, Sort } from '@/store/serverFiles'

export const isFolder = (e: FileEntry) => e.type === 'dir' || e.toDir

export function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`
}

// A Windows path starts with its drive.
export const rootOf = (path: string) => /^[A-Za-z]:\//.exec(path)?.[0] ?? '/'
export const isRoot = (path: string) => path === rootOf(path)

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function parentPath(path: string): string {
  const root = rootOf(path)
  return path.slice(0, Math.max(path.lastIndexOf('/'), root.length)) || root
}

export type Place = { id: string; name: string }
export type PlaceKind = 'server' | 'local' | 'sftp' | 'ftp'

export const placeKind = (id: string | null): PlaceKind =>
  id === '' ? 'local' : id?.startsWith('sftp:') ? 'sftp' : id?.startsWith('ftp:') ? 'ftp' : 'server'

// Where a panel or one end of a transfer is: this computer, a server, or a file link to one.
export function placeOf(servers: { id: string; name: string }[], id: string | null): Place | undefined {
  if (id === null) return undefined
  if (id === '') return { id, name: 'This computer' }
  const name = servers.find((s) => s.id === id.slice(id.indexOf(':') + 1))?.name
  return name === undefined ? undefined : { id, name }
}

export function crumbs(path: string): { name: string; path: string }[] {
  const root = rootOf(path)
  const parts = path.slice(root.length).split('/').filter(Boolean)
  return [{ name: root, path: root }, ...parts.map((name, i) => ({ name, path: root + parts.slice(0, i + 1).join('/') }))]
}

type Look = { type: string; icon: LucideIcon; tone: string }
const TEXT = 'text-muted-foreground'
const LOOKS: [string, Omit<Look, 'tone'>][] = [
  ['png jpg jpeg gif webp bmp ico svg avif', { type: 'Image', icon: FileImage }],
  ['mp4 mkv webm mov avi', { type: 'Video', icon: FileVideo }],
  ['mp3 wav ogg flac m4a', { type: 'Audio', icon: FileAudio }],
  ['zip gz tgz bz2 xz zst tar 7z rar deb rpm', { type: 'Archive', icon: FileArchive }],
  ['sh bash zsh fish ps1', { type: 'Shell script', icon: FileTerminal }],
  ['json yaml yml toml xml', { type: '', icon: FileBraces }],
  ['conf cfg ini env service timer socket', { type: 'Configuration', icon: FileCog }],
  ['py js ts tsx jsx go rs c h cpp java rb php css html lua pl', { type: '', icon: FileCode }],
  ['pem key crt cer pub', { type: 'Key or certificate', icon: FileKey }],
  ['sql db sqlite', { type: 'Database', icon: Database }],
  ['txt md log csv', { type: '', icon: FileText }],
]
const NAMED: Record<string, string> = { txt: 'Text', md: 'Markdown', log: 'Log', js: 'JavaScript', ts: 'TypeScript', py: 'Python', yml: 'YAML' }

const extension = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '')

export function fileLook(e: FileEntry): Look {
  if (e.type === 'dir') return { type: 'Folder', icon: Folder, tone: 'fill-primary/25 text-primary' }
  if (e.toDir) return { type: 'Folder link', icon: FolderSymlink, tone: 'text-primary' }
  if (e.type === 'link') return { type: 'Link', icon: FileSymlink, tone: TEXT }
  if (e.type === 'other') return { type: 'Special file', icon: File, tone: TEXT }
  const ext = extension(e.name)
  const look = LOOKS.find(([list]) => list.split(' ').includes(ext))?.[1] ?? { type: '', icon: File }
  return { icon: look.icon, tone: TEXT, type: look.type || NAMED[ext] || (ext && ext.length <= 8 ? `${ext.toUpperCase()} file` : 'File') }
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  ico: 'image/x-icon', svg: 'image/svg+xml', avif: 'image/avif',
}
export const imageMime = (name: string): string | undefined => IMAGE_MIME[extension(name)]

export const ownerText = (e: FileEntry) => (e.uid || e.gid ? `${e.owner || e.uid} : ${e.group || e.gid}` : '–')
export const ownerTitle = (e: FileEntry) =>
  e.uid || e.gid ? `Owner: ${e.owner || 'no name'} (UID ${e.uid})\nGroup: ${e.group || 'no name'} (GID ${e.gid})` : 'Owner and group are not known here'

// Folders stay on top whichever way the list is sorted, as file managers do.
export function sortEntries(entries: FileEntry[], { key, desc }: Sort): FileEntry[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const byName = (a: FileEntry, b: FileEntry) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1)
  const by = {
    name: byName,
    modified: (a: FileEntry, b: FileEntry) => a.modified.localeCompare(b.modified),
    size: (a: FileEntry, b: FileEntry) => (isFolder(a) ? 0 : a.size - b.size),
    owner: (a: FileEntry, b: FileEntry) => collator.compare(ownerText(a), ownerText(b)),
    type: (a: FileEntry, b: FileEntry) => collator.compare(fileLook(a).type, fileLook(b).type),
    permissions: (a: FileEntry, b: FileEntry) => a.perm - b.perm,
  }[key]
  return [...entries].sort(
    (a, b) => Number(isFolder(b)) - Number(isFolder(a)) || (desc ? -by(a, b) : by(a, b)) || byName(a, b),
  )
}

export function filterEntries(entries: FileEntry[], query: string): FileEntry[] {
  const q = query.trim().toLowerCase()
  return q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries
}

export function nameProblem(name: string, taken: string[]): string | null {
  if (name.trim() === '') return 'Enter a name'
  if (name === '.' || name === '..' || name.includes('/')) return 'A name cannot be . or .. or contain /'
  if (taken.includes(name)) return 'This name is already in use here'
  return null
}

// The ending of an archive that can be extracted.
export const archiveFormat = (name: string) => /(?:\.zip|\.tar|\.tar\.gz|\.tgz)$/i.exec(name)?.[0]

export function formatLeft(seconds: number): string {
  if (seconds < 0) return ''
  if (seconds < 60) return `${Math.max(1, seconds)} s left`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min left` : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`
}

export const plural = (n: number, word = 'item') => `${n} ${word}${n === 1 ? '' : 's'}`

// Deleting here can break the server, so it takes more than a click.
const SYSTEM = new Set(['bin', 'boot', 'dev', 'etc', 'lib', 'lib32', 'lib64', 'proc', 'run', 'sbin', 'sys', 'usr', 'var'])
export const isSystemPath = (path: string) => path === '/' || SYSTEM.has(path.split('/')[1])
