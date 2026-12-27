import { toast } from 'sonner'
import { ClipboardSetText } from '@/lib/runtime'
import { joinPath, parentPath, plural } from './fileInfo'
import type { PathCommand } from './paneActions'

// The way from one folder to a path, as a shell would take it.
export function relativePath(from: string, to: string): string {
  const a = from.split('/').filter(Boolean)
  const b = to.split('/').filter(Boolean)
  // Two drives of Windows have nothing in common.
  if (/^[A-Za-z]:/.test(to) && a[0] !== b[0]) return to
  let same = 0
  while (same < a.length && same < b.length && a[same] === b[same]) same++
  return [...a.slice(same).map(() => '..'), ...b.slice(same)].join('/') || '.'
}

const native = (path: string) => (/^[A-Za-z]:\//.test(path) ? path.replaceAll('/', '\\') : path)

export function pathsOf(command: PathCommand, dir: string, home: string, names: string[]): string[] {
  switch (command) {
    case 'pathAbsolute':
      return names.map((name) => native(joinPath(dir, name)))
    case 'pathRelative':
      return names.map((name) => relativePath(home || dir, joinPath(dir, name)))
    case 'pathName':
      return names
    case 'pathParent':
      return [native(parentPath(joinPath(dir, 'x')))]
  }
}

const SAID: Record<PathCommand, string> = {
  pathAbsolute: 'absolute path', pathRelative: 'relative path', pathName: 'file name', pathParent: 'parent directory path',
}

export async function copyPaths(command: PathCommand, dir: string, home: string, names: string[]) {
  const paths = pathsOf(command, dir, home, names)
  const text = paths.join('\n')
  try {
    await ClipboardSetText(text)
  } catch {
    await navigator.clipboard.writeText(text)
  }
  toast.success(paths.length === 1 ? `Copied the ${SAID[command]}` : `Copied ${plural(paths.length, SAID[command])}`, {
    description: `${paths[0]}${paths.length > 1 ? ' …' : ''}${command === 'pathRelative' && home ? ` (from ${home})` : ''}`,
    position: 'bottom-center',
  })
}
