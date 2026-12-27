import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { api, type AppsApp } from '@/lib/api'

// Which application opens which type of file, and what is installed.

export type Chosen = { id: string; name: string }
// Both show a file inside Nemesis.
export const EDITOR: Chosen = { id: 'nemesis:editor', name: 'Nemesis Text Editor' }
export const VIEWER: Chosen = { id: 'nemesis:viewer', name: 'Nemesis Text Viewer' }
export const isBuiltIn = (id: string) => id === EDITOR.id || id === VIEWER.id

// ".yaml" for a.yaml, ".env" for .env and prod.env, "dockerfile" for Dockerfile.
export function typeOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return (dot < 0 || dot === name.length - 1 ? name : name.slice(dot)).toLowerCase()
}

export function typeLabel(type: string): string {
  return type.startsWith('.') ? type : type.charAt(0).toUpperCase() + type.slice(1)
}

// What a user may type for one: "yaml", ".YAML", "*.yaml", "Dockerfile".
export function typeFrom(text: string): string | null {
  const typed = text.trim().toLowerCase().replace(/^\*/, '')
  if (!/^\.?[^\s./\\*?]+$/.test(typed)) return null
  return typed.startsWith('.') || WHOLE_NAMES.includes(typed) ? typed : `.${typed}`
}
const WHOLE_NAMES = ['dockerfile', 'containerfile', 'makefile', 'jenkinsfile', 'vagrantfile', 'procfile', 'readme', 'license', 'hosts', 'fstab', 'crontab']

const NOT_TEXT = new Set(
  ('png jpg jpeg gif webp bmp ico avif heic tif tiff psd xcf mp4 mkv webm mov avi mpg mpeg wmv flv mp3 wav ogg opus flac m4a aac ' +
    'zip gz tgz bz2 xz zst tar 7z rar deb rpm iso img jar war apk pdf doc docx xls xlsx ppt pptx odt ods odp epub ' +
    'exe dll so o a bin class pyc wasm db sqlite sqlite3 ttf otf woff woff2').split(' '),
)
export const isTextType = (type: string) => !(type.startsWith('.') && NOT_TEXT.has(type.slice(1)))

// Programs in the order they are suggested, by the end of their path.
const FAVOURED: [string, string[]][] = [
  ['.json', ['code', 'notepad++']],
  ['.env', ['code', 'sublime_text', 'subl']],
  ['.conf', ['code', 'kate']],
  ['.sh', ['code', 'sublime_text', 'subl']],
  ['.txt', ['notepad++', 'gnome-text-editor', 'mousepad', 'notepad']],
]
const USUAL = ['code', 'vscodium', 'codium', 'kate', 'sublime_text', 'subl', 'notepad++', 'gnome-text-editor', 'gedit', 'mousepad']

const programOf = (app: AppsApp) => (app.path.split(/[\\/]/).at(-1) ?? '').toLowerCase().replace(/\.(exe|app)$/, '')

// The applications that suit a type, the best first.
export function suited(type: string, apps: AppsApp[], systemDefault?: string): AppsApp[] {
  const text = isTextType(type)
  const opens = (a: AppsApp) => type.startsWith('.') && (a.extensions ?? []).includes(type.slice(1))
  const order = [...(FAVOURED.find(([t]) => t === type)?.[1] ?? []), ...USUAL]
  const rank = (a: AppsApp) => {
    if (a.id === systemDefault) return -1
    const at = text && a.text ? order.indexOf(programOf(a)) : -1
    return at >= 0 ? at : order.length + (a.text === text ? 0 : 1)
  }
  return apps.filter((a) => (text && a.text) || opens(a)).sort((a, b) => rank(a) - rank(b))
}

// The system takes these for video.
const MISTAKEN = ['.ts', '.mts']

export function systemDefault(type: string, { apps, systemDefaults }: Pick<Installed, 'apps' | 'systemDefaults'>): AppsApp | undefined {
  const find = (id: string | undefined) => apps.find((a) => a.id === id)
  const own = type.startsWith('.') && !MISTAKEN.includes(type) ? find(systemDefaults[type.slice(1)]) : undefined
  return own ?? (isTextType(type) ? find(systemDefaults.txt) : undefined)
}

type Installed = {
  apps: AppsApp[]
  systemDefaults: Record<string, string>
  loaded: boolean
  loading: boolean
  load: (refresh?: boolean) => Promise<void>
}

let asked: Promise<void> | null = null

export const useInstalledApps = create<Installed>()((set, get) => ({
  apps: [],
  systemDefaults: {},
  loaded: false,
  loading: false,
  load: (refresh = false) => {
    if (get().loaded && !refresh) return Promise.resolve()
    if (asked && !refresh) return asked
    set({ loading: true })
    const mine: Promise<void> = api.listApps(refresh).then(
      ({ apps, defaults }) => set({ apps, systemDefaults: defaults as Record<string, string>, loaded: true, loading: false }),
      (e) => {
        set({ loading: false })
        throw e
      },
    ).finally(() => {
      if (asked === mine) asked = null
    })
    asked = mine
    return mine
  },
}))

type State = {
  defaults: Record<string, Chosen>
  // Programs the user looked for themselves.
  added: AppsApp[]
  setDefault: (type: string, app: Chosen) => void
  removeDefault: (type: string) => void
  add: (app: AppsApp) => void
  // Back to what the system says.
  restore: () => void
}

export const useOpenWith = create<State>()(
  persist(
    (set) => ({
      defaults: {},
      added: [],
      setDefault: (type, { id, name }) => set((s) => ({ defaults: { ...s.defaults, [type]: { id, name } } })),
      removeDefault: (type) => set((s) => ({ defaults: Object.fromEntries(Object.entries(s.defaults).filter(([t]) => t !== type)) })),
      add: (app) => set((s) => ({ added: [...s.added.filter((a) => a.id !== app.id), app] })),
      restore: () => set({ defaults: {} }),
    }),
    { name: 'klustr.openWith' },
  ),
)

// The found applications and those the user added.
export function allApps(found: AppsApp[], added: AppsApp[]): AppsApp[] {
  return [...found, ...added.filter((a) => !found.some((f) => f.id === a.id))]
}

export type Choice = { app: Chosen | null; missing?: string }

// The same on a server, where only what the user chose replaces Nemesis itself.
// null is a picture or another file Nemesis has no text for.
export function remoteChoice(type: string, apps: AppsApp[], defaults: Record<string, Chosen>): Choice {
  const own = Object.hasOwn(defaults, type) ? defaults[type] : undefined
  if (own && (isBuiltIn(own.id) || apps.some((a) => a.id === own.id))) return { app: own }
  return { app: isTextType(type) ? EDITOR : null, missing: own?.name }
}

// What opens a file of this type on this computer. missing names a default that
// is not installed any more, which something else then stands in for.
export function choiceFor(type: string, apps: AppsApp[], systemDefaults: Record<string, string>, defaults: Record<string, Chosen>): Choice {
  const own = Object.hasOwn(defaults, type) ? defaults[type] : undefined
  if (own && (isBuiltIn(own.id) || apps.some((a) => a.id === own.id))) return { app: own }
  const system = systemDefault(type, { apps, systemDefaults })
  const app = system ?? suited(type, apps)[0] ?? (isTextType(type) ? EDITOR : null)
  return { app, missing: own?.name }
}
