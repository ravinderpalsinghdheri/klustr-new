import { create } from 'zustand'

export const ZOOM = { min: 50, max: 200, step: 10, default: 100 }
export const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24]
export const LINE_HEIGHTS = [1, 1.1, 1.2, 1.35, 1.5]

// family is the name in terminalFonts.css. Without medium a font has only a
// normal and a bold weight.
export const FONTS = [
  { id: 'jetbrains-mono', label: 'JetBrains Mono', family: 'JetBrains Mono Variable', medium: true },
  { id: 'fira-code', label: 'Fira Code', family: 'Fira Code Variable', medium: true },
  { id: 'cascadia-code', label: 'Cascadia Code', family: 'Cascadia Code Variable', medium: true },
  { id: 'ubuntu-mono', label: 'Ubuntu Mono', family: 'Ubuntu Mono', medium: false },
  { id: 'ibm-plex-mono', label: 'IBM Plex Mono', family: 'IBM Plex Mono', medium: true },
  { id: 'source-code-pro', label: 'Source Code Pro', family: 'Source Code Pro Variable', medium: true },
  { id: 'roboto-mono', label: 'Roboto Mono', family: 'Roboto Mono Variable', medium: true },
  { id: 'inconsolata', label: 'Inconsolata', family: 'Inconsolata Variable', medium: true },
  { id: 'hack', label: 'Hack', family: 'Hack', medium: false },
  { id: 'dejavu-sans-mono', label: 'DejaVu Sans Mono', family: 'DejaVu Mono', medium: false },
  { id: 'system', label: 'Monospace (System Default)', family: '', medium: true },
]

export type Appearance = {
  zoom: number
  fontSize: number
  font: string
  weight: 'normal' | 'medium' | 'bold'
  lineHeight: number
  cursorStyle: 'block' | 'bar' | 'underline'
  cursorBlink: boolean
  padding: 'compact' | 'comfortable'
}
export type Size = Pick<Appearance, 'zoom' | 'fontSize'>

export const DEFAULTS: Appearance = {
  zoom: ZOOM.default,
  fontSize: 12,
  font: 'system',
  weight: 'normal',
  lineHeight: 1,
  cursorStyle: 'block',
  cursorBlink: true,
  padding: 'compact',
}

const ALLOWED: { [K in keyof Appearance]: (v: unknown) => boolean } = {
  zoom: (v) => typeof v === 'number' && v >= ZOOM.min && v <= ZOOM.max,
  fontSize: (v) => FONT_SIZES.includes(v as number),
  font: (v) => FONTS.some((f) => f.id === v),
  weight: (v) => ['normal', 'medium', 'bold'].includes(v as string),
  lineHeight: (v) => LINE_HEIGHTS.includes(v as number),
  cursorStyle: (v) => ['block', 'bar', 'underline'].includes(v as string),
  cursorBlink: (v) => typeof v === 'boolean',
  padding: (v) => v === 'compact' || v === 'comfortable',
}

const KEY = 'klustr.terminal.appearance'

function read(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}
    const known = Object.entries(ALLOWED).filter(([k, ok]) => ok(saved[k])).map(([k]) => [k, saved[k]])
    return { ...DEFAULTS, ...Object.fromEntries(known) }
  } catch {
    return DEFAULTS
  }
}

function write(shared: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(shared))
  } catch {
    // They still apply until the application closes.
  }
}

type State = {
  shared: Appearance
  // The sessions with a size of their own, which ends with them.
  own: Record<string, Size>
  set: (change: Partial<Omit<Appearance, keyof Size>>) => void
  // Goes to the session alone when it has a size of its own.
  resize: (sessionId: string | null, change: Partial<Size>) => void
  setOwn: (sessionId: string, on: boolean) => void
  resetAll: () => void
}

export const useTerminalAppearance = create<State>((set) => {
  const share = (change: Partial<Appearance>) =>
    set((s) => {
      const shared = { ...s.shared, ...change }
      write(shared)
      return { shared }
    })
  return {
    shared: read(),
    own: {},
    set: share,
    resize: (id, change) => {
      const own = id === null ? undefined : useTerminalAppearance.getState().own[id]
      if (id === null || !own) share(change)
      else set((s) => ({ own: { ...s.own, [id]: { ...own, ...change } } }))
    },
    setOwn: (id, on) =>
      set((s) => {
        const own = { ...s.own }
        if (on) own[id] = { zoom: s.shared.zoom, fontSize: s.shared.fontSize }
        else delete own[id]
        return { own }
      }),
    resetAll: () => {
      write(DEFAULTS)
      set({ shared: DEFAULTS, own: {} })
    },
  }
})

// Every window is a page of its own. This is how one hears of another.
window.addEventListener('storage', (e) => {
  if (e.key === KEY || e.key === null) useTerminalAppearance.setState({ shared: read() })
})

export const appearanceOf = (s: Pick<State, 'shared' | 'own'>, sessionId: string | null): Appearance =>
  sessionId !== null && s.own[sessionId] ? { ...s.shared, ...s.own[sessionId] } : s.shared

export function zoomBy(sessionId: string | null, steps: number) {
  const s = useTerminalAppearance.getState()
  const zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, appearanceOf(s, sessionId).zoom + steps * ZOOM.step))
  s.resize(sessionId, { zoom })
}

export function nextFontSize(size: number, step: 1 | -1): number {
  const found = step > 0 ? FONT_SIZES.find((x) => x > size) : FONT_SIZES.filter((x) => x < size).at(-1)
  return found ?? size
}

export const effectiveSize = (a: Size) => Math.round((a.fontSize * a.zoom) / 10) / 10
