import type { ITerminalOptions, Terminal } from '@xterm/xterm'
import { appearanceOf, effectiveSize, FONTS, useTerminalAppearance, zoomBy, type Appearance } from '@/store/terminalAppearance'
import { SHELL_TERMINAL_OPTIONS } from './terminalOptions'
import './terminalFonts.css'
import { IS_MAC } from './xtermClipboard'

const WEIGHT = { normal: 400, medium: 500, bold: 700 }
export const PADDING = { compact: '4px 8px', comfortable: '12px 16px' }

const familyOf = (a: Appearance) => FONTS.find((f) => f.id === a.font)?.family ?? ''

// The usual fonts follow, for the symbols a font does not have.
export function fontStack(a: Appearance): string {
  const family = familyOf(a)
  return family ? `"${family}", ${SHELL_TERMINAL_OPTIONS.fontFamily}` : SHELL_TERMINAL_OPTIONS.fontFamily!
}
// Some of the bundled fonts would draw != as one sign.
export const ligaturesOf = (a: Appearance) => (familyOf(a) ? 'none' : '')
export const weightOf = (a: Appearance) => WEIGHT[a.weight]

// xterm measures a font once, when it is set, so it has to be there by then.
const loaded = new Set<string>([''])
async function loadFont(family: string) {
  if (loaded.has(family) || !document.fonts) return
  await Promise.allSettled(Object.values(WEIGHT).map((w) => document.fonts.load(`${w} 12px "${family}"`)))
  loaded.add(family)
}

function optionsOf(a: Appearance): ITerminalOptions {
  return {
    fontSize: effectiveSize(a),
    fontWeight: weightOf(a),
    lineHeight: a.lineHeight,
    cursorStyle: a.cursorStyle,
    cursorBlink: a.cursorBlink,
  }
}

const current = (sessionId: string) => appearanceOf(useTerminalAppearance.getState(), sessionId)

export const initialAppearance = (sessionId: string): ITerminalOptions => optionsOf(current(sessionId))

// Steps of the zoom for a key, 0 to reset it, null when it is not such a key.
// Ctrl+_ stays with the shell, where it undoes.
export function zoomKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): number | null {
  if (e.altKey || !(e.ctrlKey || (IS_MAC && e.metaKey)) || (!IS_MAC && e.metaKey)) return null
  if (e.key === '+' || e.key === '=') return 1
  if (e.key === '-') return -1
  return e.key === '0' ? 0 : null
}

// Keeps a terminal as the settings have it, without touching its connection.
// apply is also to be called before it is fitted: while hidden it cannot be
// measured, so nothing but its background is changed then.
export function followAppearance(term: Terminal, host: HTMLElement, sessionId: string, fit: () => void) {
  let done: Appearance | null = null
  let disposed = false

  const paint = (a: Appearance) => {
    // It would show black around the text, whatever the theme.
    term.element?.querySelector<HTMLElement>('.xterm-viewport')?.style.setProperty('background-color', 'transparent')
    host.style.background = a.padding === 'comfortable' ? (term.options.theme?.background ?? '') : ''
  }
  const apply = () => {
    const a = current(sessionId)
    if (disposed) return
    paint(a)
    if (host.offsetWidth === 0 || a === done || JSON.stringify(a) === JSON.stringify(done)) return
    const family = familyOf(a)
    if (document.fonts && !loaded.has(family)) {
      void loadFont(family).then(update)
      return
    }
    done = a
    term.options = { ...optionsOf(a), fontFamily: fontStack(a) }
    if (!term.element) return
    // On this element, as the fit addon takes only its padding off.
    term.element.style.padding = PADDING[a.padding]
    term.element.style.fontVariantLigatures = ligaturesOf(a)
  }
  const update = () => {
    apply()
    if (!disposed) fit()
  }
  // A turning wheel asks for many sizes, of which only the last one counts.
  let frame = 0
  const unsubscribe = useTerminalAppearance.subscribe(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(update)
  })

  const onKey = (e: KeyboardEvent) => {
    const steps = zoomKey(e)
    if (steps === null) return
    e.preventDefault()
    e.stopPropagation()
    if (steps === 0) useTerminalAppearance.getState().resize(sessionId, { zoom: 100 })
    else zoomBy(sessionId, steps)
  }
  let turned = 0
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return
    e.preventDefault()
    e.stopPropagation()
    // A touchpad sends many small turns, a wheel few large ones.
    const by = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 40
    turned = Math.sign(by) === Math.sign(turned) ? turned + by : by
    if (Math.abs(turned) < 40) return
    zoomBy(sessionId, turned < 0 ? 1 : -1)
    turned = 0
  }
  host.addEventListener('keydown', onKey, true)
  host.addEventListener('wheel', onWheel, { capture: true, passive: false })

  return {
    apply,
    dispose: () => {
      disposed = true
      unsubscribe()
      cancelAnimationFrame(frame)
      host.removeEventListener('keydown', onKey, true)
      host.removeEventListener('wheel', onWheel, true)
      if (useTerminalAppearance.getState().own[sessionId]) useTerminalAppearance.getState().setOwn(sessionId, false)
    },
  }
}
