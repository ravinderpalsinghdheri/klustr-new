import { AppWindow, FilePen, FileText, Search, Settings2, Star } from 'lucide-react'
import type { AppsApp } from '@/lib/api'
import { choiceFor, EDITOR, isTextType, suited, systemDefault, typeLabel, typeOf, VIEWER, type Chosen } from '@/store/openWith'
import type { PlaceKind } from './fileInfo'
import type { SubEntry } from './paneActions'

// More are a click away under Choose Another Application.
const MOST = 6

type Known = { apps: AppsApp[]; systemDefaults: Record<string, string>; defaults: Record<string, Chosen> }

// The Open with submenu of the FTP / SFTP window. A file on a server can only
// be shown in Nemesis itself.
export function openWithMenu(name: string, kind: PlaceKind, { apps, systemDefaults, defaults }: Known): SubEntry[] {
  const type = typeOf(name)
  const local = kind === 'local'
  const chosen = choiceFor(type, apps, systemDefaults, defaults).app
  const current = local ? chosen?.id : defaults[type]?.id === VIEWER.id ? VIEWER.id : EDITOR.id
  const best = local ? suited(type, apps, systemDefault(type, { apps, systemDefaults })?.id) : []
  // The default is always there, however far down it would be.
  const shown = best.filter((a, i) => i < MOST || a.id === current)
  const other = local && current && !best.some((a) => a.id === current) ? apps.filter((a) => a.id === current) : []
  const builtIn: SubEntry[] = isTextType(type)
    ? [
        { command: 'edit', label: EDITOR.name, icon: FilePen, checked: current === EDITOR.id },
        { command: 'view', label: VIEWER.name, icon: FileText, checked: current === VIEWER.id },
      ]
    : []
  const list: SubEntry[] = [
    ...[...shown, ...other].map((a): SubEntry => ({ command: `with:${a.id}`, label: a.name, icon: AppWindow, image: a.icon, checked: a.id === current })),
    ...builtIn,
  ]
  return [
    ...list,
    ...(list.length > 0 ? (['-'] as const) : []),
    { command: 'setDefault', label: `Set Default for ${typeLabel(type)}…`, icon: Star },
    ...(local ? [{ command: 'chooseApp', label: 'Choose Another Application…', icon: Search } as const] : []),
    { command: 'manageApps', label: 'Manage Default Applications…', icon: Settings2 },
  ]
}
