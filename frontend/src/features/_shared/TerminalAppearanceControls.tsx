import type { ReactNode } from 'react'
import { Minus, Plus, RotateCcw, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { OptionSelect } from '@/features/servers/OptionSelect'
import { SegmentedSwitch } from '@/features/servers/SegmentedSwitch'
import { cn } from '@/lib/utils'
import {
  appearanceOf,
  DEFAULTS,
  effectiveSize,
  FONT_SIZES,
  FONTS,
  LINE_HEIGHTS,
  nextFontSize,
  useTerminalAppearance,
  ZOOM,
  zoomBy,
  type Appearance,
} from '@/store/terminalAppearance'
import { useUIStore } from '@/store/ui'
import { fontStack, ligaturesOf, PADDING, weightOf } from './terminalAppearance'
import { xtermThemeFor } from './xtermTheme'

// The zoom and the settings of the terminals, for their toolbar. onDone gives
// the focus back to the terminal.
export function TerminalAppearanceControls({ sessionId, onDone }: { sessionId: string | null; onDone: () => void }) {
  const zoom = useTerminalAppearance((s) => appearanceOf(s, sessionId).zoom)
  const change = (action: () => void) => () => {
    action()
    onDone()
  }
  return (
    <>
      <ZoomButtons zoom={zoom} sessionId={sessionId} wrap={change} />
      <Popover>
        <PopoverTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label="Terminal appearance" title="Terminal appearance">
            <Settings />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Terminal appearance"
          className="max-h-(--radix-popover-content-available-height) w-88 gap-1 overflow-y-auto text-xs"
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            onDone()
          }}
        >
          <Panel sessionId={sessionId} />
        </PopoverContent>
      </Popover>
    </>
  )
}

function ZoomButtons({ zoom, sessionId, wrap }: { zoom: number; sessionId: string | null; wrap: (action: () => void) => () => void }) {
  return (
    <div role="group" aria-label="Zoom" className="flex items-center">
      <Icon icon={<Minus />} label="Zoom out (Ctrl+-)" disabled={zoom <= ZOOM.min} onClick={wrap(() => zoomBy(sessionId, -1))} />
      <Button
        size="xs"
        variant="ghost"
        className="w-11 px-0 tabular-nums"
        aria-label={`Reset zoom, now ${zoom}%`}
        title="Reset zoom (Ctrl+0)"
        onClick={wrap(() => useTerminalAppearance.getState().resize(sessionId, { zoom: ZOOM.default }))}
      >
        {zoom}%
      </Button>
      <Icon icon={<Plus />} label="Zoom in (Ctrl++)" disabled={zoom >= ZOOM.max} onClick={wrap(() => zoomBy(sessionId, 1))} />
    </div>
  )
}

function Icon({ icon, label, disabled, onClick }: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="icon-xs" variant="ghost" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {icon}
    </Button>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  )
}

function Panel({ sessionId }: { sessionId: string | null }) {
  const a = useTerminalAppearance((s) => s.shared)
  const own = useTerminalAppearance((s) => (sessionId === null ? undefined : s.own[sessionId]))
  const { set, resize, setOwn, resetAll } = useTerminalAppearance.getState()
  const size = own ?? a
  const noMedium = a.weight === 'medium' && !FONTS.find((f) => f.id === a.font)?.medium
  return (
    <>
      <Preview a={{ ...a, ...own }} />
      <Row label="Zoom level">
        <ZoomButtons zoom={size.zoom} sessionId={sessionId} wrap={(action) => action} />
      </Row>
      <Row label="Font size">
        {size.fontSize !== DEFAULTS.fontSize && (
          <Icon icon={<RotateCcw />} label={`Reset font size to ${DEFAULTS.fontSize}px`} onClick={() => resize(sessionId, { fontSize: DEFAULTS.fontSize })} />
        )}
        <Icon icon={<Minus />} label="Decrease font size" disabled={size.fontSize <= FONT_SIZES[0]} onClick={() => resize(sessionId, { fontSize: nextFontSize(size.fontSize, -1) })} />
        <OptionSelect
          label="Font size"
          size="sm"
          className="w-20 text-xs"
          options={FONT_SIZES.map((s) => ({ id: String(s), label: `${s}px` }))}
          value={String(size.fontSize)}
          onChange={(s) => resize(sessionId, { fontSize: Number(s) })}
        />
        <Icon icon={<Plus />} label="Increase font size" disabled={size.fontSize >= FONT_SIZES.at(-1)!} onClick={() => resize(sessionId, { fontSize: nextFontSize(size.fontSize, 1) })} />
      </Row>
      {sessionId !== null && (
        <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
          <Checkbox checked={!!own} onChange={() => setOwn(sessionId, !own)} />
          Zoom and font size only for this session
        </label>
      )}
      <div className="my-1 border-t border-border" />
      <Row label="Font family">
        <OptionSelect label="Font family" size="sm" className="w-52 text-xs" options={FONTS} value={a.font} onChange={(font) => set({ font })} />
      </Row>
      <Row label="Font weight">
        <SegmentedSwitch
          label="Font weight"
          options={[
            { id: 'normal', label: 'Normal' },
            { id: 'medium', label: 'Medium' },
            { id: 'bold', label: 'Bold' },
          ]}
          value={a.weight}
          onChange={(weight) => set({ weight })}
        />
      </Row>
      {noMedium && <p className="text-right text-[11px] text-muted-foreground">This font has no medium weight and shows as normal.</p>}
      <Row label="Line height">
        <OptionSelect
          label="Line height"
          size="sm"
          className="w-20 text-xs"
          options={LINE_HEIGHTS.map((h) => ({ id: String(h), label: h.toFixed(2) }))}
          value={String(a.lineHeight)}
          onChange={(h) => set({ lineHeight: Number(h) })}
        />
      </Row>
      <Row label="Cursor style">
        <SegmentedSwitch
          label="Cursor style"
          options={[
            { id: 'block', label: 'Block' },
            { id: 'bar', label: 'Line' },
            { id: 'underline', label: 'Underline' },
          ]}
          value={a.cursorStyle}
          onChange={(cursorStyle) => set({ cursorStyle })}
        />
      </Row>
      <Row label="Cursor blink">
        <SegmentedSwitch
          label="Cursor blink"
          options={[
            { id: 'on', label: 'On' },
            { id: 'off', label: 'Off' },
          ]}
          value={a.cursorBlink ? 'on' : 'off'}
          onChange={(blink) => set({ cursorBlink: blink === 'on' })}
        />
      </Row>
      <Row label="Padding">
        <SegmentedSwitch
          label="Padding"
          options={[
            { id: 'compact', label: 'Compact' },
            { id: 'comfortable', label: 'Comfortable' },
          ]}
          value={a.padding}
          onChange={(padding) => set({ padding })}
        />
      </Row>
      <Button size="sm" variant="outline" className="mt-1 text-xs" onClick={resetAll}>
        <RotateCcw /> Reset all appearance settings
      </Button>
    </>
  )
}

function Preview({ a }: { a: Appearance }) {
  const theme = xtermThemeFor(useUIStore((s) => s.themeId))
  const cursor = { block: 'w-[1ch]', bar: 'w-0.5', underline: 'w-[1ch] self-end !h-0.5' }[a.cursorStyle]
  return (
    <div
      role="img"
      aria-label="Preview"
      className="mb-1 h-16 shrink-0 overflow-hidden rounded-md border border-border whitespace-pre"
      style={{
        background: theme.background,
        color: theme.foreground,
        fontFamily: fontStack(a),
        fontSize: effectiveSize(a),
        fontWeight: weightOf(a),
        lineHeight: 1.2 * a.lineHeight,
        padding: PADDING[a.padding],
        fontVariantLigatures: ligaturesOf(a),
      }}
    >
      <div>
        <span style={{ color: theme.green }}>user@server</span>:<span style={{ color: theme.blue }}>~</span>$ ls -l
      </div>
      <div>-rw-r--r-- 0O 1lI {'{}[]'} =&gt; !=</div>
      <div className="flex">
        $ <span aria-hidden className={cn('h-[1.2em]', cursor, a.cursorBlink && 'animate-pulse')} style={{ background: theme.cursor ?? theme.foreground }} />
      </div>
    </div>
  )
}
