import {
  Archive, ClipboardCopy, Copy, Download, FilePen, FilePlus, FileText, Folder, FolderPlus, FolderUp, Image, KeyRound, PackageOpen, Pencil,
  RefreshCw, Settings2, Trash2, Upload,
  type LucideIcon,
} from 'lucide-react'
import type { FileEntry } from '@/store/serverFiles'
import { archiveFormat, imageMime, isFolder, type PlaceKind } from './fileInfo'

export type PathCommand = 'pathAbsolute' | 'pathRelative' | 'pathName' | 'pathParent'
export type Command =
  | PathCommand | 'compress' | 'extract'
  | 'open' | 'edit' | 'view' | 'image' | 'copy' | 'copyTo' | 'rename' | 'delete' | 'refresh' | 'newFolder' | 'permissions'
  | 'newFile' | 'uploadFiles' | 'uploadFolders' | 'download'
  | 'openFile' | 'chooseApp' | 'setDefault' | 'manageApps' | `with:${string}`

export type MenuEntry =
  | '-'
  | { command: Command; label: string; icon: LucideIcon; disabled?: boolean; destructive?: boolean; hint?: string }
  | { label: string; icon: LucideIcon; disabled?: boolean; items: SubEntry[] }
// image is a data URI and takes the place of the icon.
export type SubEntry = '-' | { command: Command; label: string; icon: LucideIcon; image?: string; checked?: boolean }

export const isPathCommand = (c: Command): c is PathCommand => c.startsWith('path')

export const openCommand = (e: FileEntry): Command => (isFolder(e) ? 'open' : imageMime(e.name) ? 'image' : 'edit')

// What the right-click menu offers for the selected entries. target names the
// other panel's server, null when nothing can be copied there. What a kind of
// place cannot do is left out. openWith is for the places with a list of their own.
// toServer is set when both panels of an FTP / SFTP window show servers.
export function paneMenu(selected: FileEntry[], target: string | null, readOnly: boolean, kind: PlaceKind = 'server', openWith: SubEntry[] = [], toServer = false): MenuEntry[] {
  const only = (kinds: PlaceKind[], entry: MenuEntry) => (kinds.includes(kind) ? [entry] : [])
  // A copy to this computer changes nothing on a server.
  const copy = {
    server: { label: 'Copy to target directory', icon: Copy, blocked: readOnly },
    local: { label: 'Upload', icon: Upload, blocked: readOnly },
    sftp: toServer ? { label: 'Copy', icon: Copy, blocked: readOnly } : { label: 'Download', icon: Download, blocked: false },
    ftp: { label: 'Download', icon: Download, blocked: false },
  }[kind]
  const one = selected.length === 1 ? selected[0] : null
  const none = selected.length === 0
  const file = one && !isFolder(one) && one.type !== 'other'
  return [
    { command: 'open', label: 'Open', icon: Folder, disabled: !one || one.type === 'other', hint: 'Enter' },
    ...only(['local', 'sftp'], { label: 'Open with', icon: FileText, disabled: !file, items: openWith }),
    ...only(['server'], {
      label: 'Open with',
      icon: FileText,
      disabled: !file,
      items: [
        { command: 'edit', label: 'Text editor', icon: FilePen },
        { command: 'view', label: 'Text viewer', icon: FileText },
        { command: 'image', label: 'Image viewer', icon: Image },
      ],
    }),
    { command: 'copy', label: copy.label, icon: copy.icon, disabled: none || copy.blocked || target === null },
    { command: 'rename', label: 'Rename', icon: Pencil, disabled: !one || readOnly, hint: 'F2' },
    { command: 'delete', label: 'Delete', icon: Trash2, disabled: none || readOnly, destructive: true, hint: 'Del' },
    '-',
    { command: 'refresh', label: 'Refresh', icon: RefreshCw, hint: 'F5' },
    { command: 'newFolder', label: 'New Folder', icon: FolderPlus, disabled: readOnly },
    ...only(['server', 'local', 'sftp'], {
      command: 'permissions', label: 'Edit Permissions', icon: KeyRound,
      disabled: none || readOnly || selected.some((e) => e.type === 'link'),
    }),
    '-',
    ...only(['server', 'local', 'sftp'], { command: 'compress', label: 'Compress…', icon: Archive, disabled: none || readOnly }),
    ...(one && !isFolder(one) && archiveFormat(one.name)
      ? only(['server', 'local', 'sftp'], { command: 'extract', label: 'Extract…', icon: PackageOpen, disabled: readOnly })
      : []),
    {
      label: 'Copy Path',
      icon: ClipboardCopy,
      disabled: none,
      items: [
        { command: 'pathAbsolute', label: 'Copy Absolute Path', icon: ClipboardCopy },
        { command: 'pathRelative', label: 'Copy Relative Path', icon: ClipboardCopy },
        { command: 'pathName', label: 'Copy File Name', icon: ClipboardCopy },
        { command: 'pathParent', label: 'Copy Parent Directory Path', icon: ClipboardCopy },
      ],
    },
    '-',
    ...only(['server', 'local', 'sftp'], { command: 'newFile', label: 'New File', icon: FilePlus, disabled: readOnly }),
    ...only(['local', 'sftp', 'ftp'], { command: 'copyTo', label: 'Copy to target directory…', icon: Copy, disabled: none || copy.blocked || target === null }),
    ...only(['server', 'sftp', 'ftp'], { command: 'uploadFiles', label: 'Upload files…', icon: Upload, disabled: readOnly }),
    ...only(['server', 'sftp', 'ftp'], { command: 'uploadFolders', label: 'Upload folders…', icon: FolderUp, disabled: readOnly }),
    ...only(['server'], { command: 'download', label: 'Download…', icon: Download, disabled: none }),
  ]
}

const FOR_THE_FOLDER: Command[] = ['newFolder', 'newFile', 'uploadFiles', 'uploadFolders']

// The right-click menu of the FTP / SFTP window. What makes no sense for the
// selection is left out; what is only not possible now stays, with the reason.
export function smartMenu(selected: FileEntry[], target: string | null, readOnly: boolean, kind: PlaceKind, openWith: SubEntry[], toServer = false): { entries: MenuEntry[]; notes: string[] } {
  const possible = paneMenu(selected, 'any', false, kind, openWith, toServer)
  const fits = (e: MenuEntry, i: number) => {
    const best = possible[i]
    if (e === '-' || best === '-') return true
    return !best.disabled && !(selected.length > 1 && 'command' in e && FOR_THE_FOLDER.includes(e.command))
  }
  const entries = paneMenu(selected, target, readOnly, kind, openWith, toServer)
    .filter(fits)
    .filter((e, i, all) => e !== '-' || (i > 0 && i < all.length - 1 && all[i + 1] !== '-'))
  const off = entries.flatMap((e) => (e !== '-' && e.disabled ? ['command' in e ? e.command : e.label] : []))
  const copies = off.includes('copyTo')
  const lost = copies && target === null
  return {
    entries,
    notes: [
      ...(readOnly && off.some((c) => c !== 'copyTo' && c !== 'copy') ? ['Read-only mode is on'] : []),
      ...(lost ? ['The other panel is not connected'] : []),
    ],
  }
}

// The Actions dropdown: the same entries in an order of their own.
export function actionsMenu(...args: Parameters<typeof paneMenu>): MenuEntry[] {
  const all = paneMenu(...args)
  const groups = [
    ['copy', 'copyTo', 'compress', 'extract', 'Copy Path'],
    ['newFolder', 'newFile', 'uploadFiles', 'uploadFolders', 'download'],
    ['permissions', 'refresh'],
  ]
  const kind = args[3]
  return [
    ...groups.flatMap((group, i) => [
      ...(i > 0 ? (['-'] as const) : []),
      ...group.flatMap((wanted) => all.filter((e) => e !== '-' && ('command' in e ? e.command : e.label) === wanted)),
    ]),
    ...(kind === 'local' || kind === 'sftp' ? [{ command: 'manageApps', label: 'Default Applications…', icon: Settings2 } as const] : []),
  ]
}
