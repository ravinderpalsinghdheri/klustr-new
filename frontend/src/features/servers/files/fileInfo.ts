import {
  Database, File, FileArchive, FileAudio, FileBraces, FileCode, FileCog, FileImage, FileKey, FileSymlink, FileTerminal,
  FileText, FileVideo, Folder, FolderSymlink, type LucideIcon,
} from 'lucide-react'
import type { FileEntry, Sort } from '@/store/serverFiles'

export const isFolder = (e: FileEntry) => e.type === 'dir' || e.toDir

export function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`
}

export function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

export function crumbs(path: string): { name: string; path: string }[] {
  const parts = path.split('/').filter(Boolean)
  return [{ name: '/', path: '/' }, ...parts.map((name, i) => ({ name, path: `/${parts.slice(0, i + 1).join('/')}` }))]
}

type Look = { type: string; icon: LucideIcon; tone: string }
const TEXT = 'text-muted-foreground'
const LOOKS: [string, Look][] = [
  ['png jpg jpeg gif webp bmp ico svg avif', { type: 'Image', icon: FileImage, tone: 'text-fuchsia-500' }],
  ['mp4 mkv webm mov avi', { type: 'Video', icon: FileVideo, tone: 'text-rose-500' }],
  ['mp3 wav ogg flac m4a', { type: 'Audio', icon: FileAudio, tone: 'text-rose-500' }],
  ['zip gz tgz bz2 xz zst tar 7z rar deb rpm', { type: 'Archive', icon: FileArchive, tone: 'text-amber-500' }],
  ['sh bash zsh fish ps1', { type: 'Shell script', icon: FileTerminal, tone: 'text-emerald-500' }],
  ['json yaml yml toml xml', { type: '', icon: FileBraces, tone: 'text-sky-500' }],
  ['conf cfg ini env service timer socket', { type: 'Configuration', icon: FileCog, tone: 'text-sky-500' }],
  ['py js ts tsx jsx go rs c h cpp java rb php css html lua pl', { type: '', icon: FileCode, tone: 'text-sky-500' }],
  ['pem key crt cer pub', { type: 'Key or certificate', icon: FileKey, tone: 'text-amber-500' }],
  ['sql db sqlite', { type: 'Database', icon: Database, tone: 'text-violet-500' }],
  ['txt md log csv', { type: '', icon: FileText, tone: TEXT }],
]
const NAMED: Record<string, string> = { txt: 'Text', md: 'Markdown', log: 'Log', js: 'JavaScript', ts: 'TypeScript', py: 'Python', yml: 'YAML' }

const extension = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '')

export function fileLook(e: FileEntry): Look {
  if (e.type === 'dir') return { type: 'Folder', icon: Folder, tone: 'fill-primary/25 text-primary' }
  if (e.toDir) return { type: 'Folder link', icon: FolderSymlink, tone: 'text-primary' }
  if (e.type === 'link') return { type: 'Link', icon: FileSymlink, tone: TEXT }
  if (e.type === 'other') return { type: 'Special file', icon: File, tone: TEXT }
  const ext = extension(e.name)
  const look = LOOKS.find(([list]) => list.split(' ').includes(ext))?.[1] ?? { type: '', icon: File, tone: TEXT }
  return { ...look, type: look.type || NAMED[ext] || (ext && ext.length <= 8 ? `${ext.toUpperCase()} file` : 'File') }
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  ico: 'image/x-icon', svg: 'image/svg+xml', avif: 'image/avif',
}
export const imageMime = (name: string): string | undefined => IMAGE_MIME[extension(name)]

// Folders stay on top whichever way the list is sorted, as file managers do.
export function sortEntries(entries: FileEntry[], { key, desc }: Sort): FileEntry[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const byName = (a: FileEntry, b: FileEntry) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1)
  const by = {
    name: byName,
    modified: (a: FileEntry, b: FileEntry) => a.modified.localeCompare(b.modified),
    size: (a: FileEntry, b: FileEntry) => (isFolder(a) ? 0 : a.size - b.size),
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
