import {
  Copy, Download, FilePen, FilePlus, FileText, Folder, FolderPlus, FolderUp, Image, KeyRound, Pencil, RefreshCw, Trash2, Upload,
  type LucideIcon,
} from 'lucide-react'
import type { FileEntry } from '@/store/serverFiles'
import { imageMime, isFolder } from './fileInfo'

export type Command =
  | 'open' | 'edit' | 'view' | 'image' | 'copy' | 'rename' | 'delete' | 'refresh' | 'newFolder' | 'permissions'
  | 'newFile' | 'uploadFiles' | 'uploadFolders' | 'download'

export type MenuEntry =
  | '-'
  | { command: Command; label: string; icon: LucideIcon; disabled?: boolean; destructive?: boolean; hint?: string }
  | { label: string; icon: LucideIcon; disabled?: boolean; items: { command: Command; label: string; icon: LucideIcon }[] }

export const openCommand = (e: FileEntry): Command => (isFolder(e) ? 'open' : imageMime(e.name) ? 'image' : 'edit')

// What the right-click menu offers for the selected entries. target names the
// other panel's server, null when nothing can be copied there.
export function paneMenu(selected: FileEntry[], target: string | null, readOnly: boolean): MenuEntry[] {
  const one = selected.length === 1 ? selected[0] : null
  const none = selected.length === 0
  const file = one && !isFolder(one) && one.type !== 'other'
  return [
    { command: 'open', label: 'Open', icon: Folder, disabled: !one || one.type === 'other', hint: 'Enter' },
    {
      label: 'Open with',
      icon: FileText,
      disabled: !file,
      items: [
        { command: 'edit', label: 'Text editor', icon: FilePen },
        { command: 'view', label: 'Text viewer', icon: FileText },
        { command: 'image', label: 'Image viewer', icon: Image },
      ],
    },
    { command: 'copy', label: 'Copy to target directory', icon: Copy, disabled: none || readOnly || target === null },
    { command: 'rename', label: 'Rename', icon: Pencil, disabled: !one || readOnly, hint: 'F2' },
    { command: 'delete', label: 'Delete', icon: Trash2, disabled: none || readOnly, destructive: true, hint: 'Del' },
    '-',
    { command: 'refresh', label: 'Refresh', icon: RefreshCw, hint: 'F5' },
    { command: 'newFolder', label: 'New Folder', icon: FolderPlus, disabled: readOnly },
    {
      command: 'permissions', label: 'Edit Permissions', icon: KeyRound,
      disabled: none || readOnly || selected.some((e) => e.type === 'link'),
    },
    '-',
    { command: 'newFile', label: 'New File', icon: FilePlus, disabled: readOnly },
    { command: 'uploadFiles', label: 'Upload files…', icon: Upload, disabled: readOnly },
    { command: 'uploadFolders', label: 'Upload folders…', icon: FolderUp, disabled: readOnly },
    { command: 'download', label: 'Download…', icon: Download, disabled: none },
  ]
}
