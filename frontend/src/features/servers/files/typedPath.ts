import { joinPath, rootOf } from './fileInfo'

const DRIVE = /^[A-Za-z]:/

// What a typed path means: from the open folder unless it starts at the root
// or, with ~, at the home folder.
export function resolveTyped(typed: string, base: string, home: string): string {
  let path = DRIVE.test(typed) ? typed.replaceAll('\\', '/') : typed
  if (path === '~' || path.startsWith('~/')) path = (home || base) + path.slice(1)
  else if (!path.startsWith('/') && !DRIVE.test(path)) path = `${base}/${path}`
  if (/^[A-Za-z]:$/.test(path)) path += '/'
  const root = rootOf(path)
  const parts: string[] = []
  for (const part of path.slice(root.length).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return root + parts.join('/')
}

// The part that names a folder, and the start of a name after it.
export function splitTyped(typed: string): { head: string; tail: string } {
  const text = DRIVE.test(typed) ? typed.replaceAll('\\', '/') : typed
  const at = text.lastIndexOf('/') + 1
  const tail = text.slice(at)
  return tail === '~' && at === 0 ? { head: '~/', tail: '' } : tail === '..' ? { head: `${text}/`, tail: '' } : { head: text.slice(0, at), tail }
}

// The typed path without its last folder, for Backspace after a slash.
export function withoutLast(typed: string): string | null {
  if (!typed.endsWith('/') || /(^|\/)(\.\.?|~)\/$/.test(typed)) return null
  const at = typed.lastIndexOf('/', typed.length - 2)
  return at < 0 ? '' : at + 1 === typed.length ? null : typed.slice(0, at + 1)
}

export type Suggestion = {
  name: string
  path: string
  // What the field holds once this is taken.
  text: string
  // How much of the name was typed.
  matched: number
}

export function matching(names: string[], head: string, tail: string, base: string, home: string): Suggestion[] {
  const start = tail.toLowerCase()
  const dir = resolveTyped(head || '.', base, home)
  return names
    .filter((name) => name.toLowerCase().startsWith(start) && (tail.startsWith('.') || !name.startsWith('.')))
    .map((name) => ({ name, path: joinPath(dir, name), text: `${head}${name}/`, matched: tail.length }))
}

// What all names have in common, for Tab.
export function commonStart(names: string[]): string {
  let common = names[0] ?? ''
  for (const name of names) while (!name.startsWith(common)) common = common.slice(0, -1)
  return common
}
