import type { ITerminalOptions } from '@xterm/xterm'

// What every interactive shell in the app shares; the theme is set by the caller.
export const SHELL_TERMINAL_OPTIONS: ITerminalOptions = {
  cursorBlink: true,
  convertEol: false,
  // Front of the stack is Nerd Font families. Powerlevel10k, starship
  // and most modern prompts emit Private Use Area glyphs (Apple logo,
  // git branch, ⎈ kubectl, …) that only render in a Nerd Font; we
  // try the four most common installers in order and fall back to
  // plain monospace so users without a Nerd Font still get text.
  fontFamily:
    '"MesloLGS NF", "MesloLGM NF", "MesloLGL Nerd Font Mono", "MesloLGL Nerd Font", "MesloLGS Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", "FiraCode Nerd Font Mono", "FiraCode Nerd Font", "Hack Nerd Font Mono", "Hack Nerd Font", "JetBrains Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  fontSize: 12,
  scrollback: 10_000,
  // xterm builds its own glyphs for box-drawing / block chars when
  // the chosen font does not carry them, and rescales the few
  // Powerline triangles that otherwise spill past the cell width.
  customGlyphs: true,
  rescaleOverlappingGlyphs: true,
}
