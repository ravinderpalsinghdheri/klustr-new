import { useState } from 'react'
import { AppWindow, FilePen, FileText, Plus, RefreshCw, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api, type AppsApp } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  allApps, EDITOR, isBuiltIn, isTextType, suited, systemDefault, typeFrom, typeLabel, useInstalledApps, useOpenWith, VIEWER, type Chosen,
} from '@/store/openWith'
import { CHOSEN } from '../menuStyle'
import { ConfirmDialog } from '../parts'
import { FormDialog } from './FormDialog'

export function AppIcon({ id, icon, className }: { id: string; icon?: string; className?: string }) {
  if (icon) return <img src={icon} alt="" className={cn('size-4 shrink-0 object-contain', className)} />
  const Icon = id === EDITOR.id ? FilePen : id === VIEWER.id ? FileText : AppWindow
  return <Icon className={cn('size-4 shrink-0 text-muted-foreground', className)} aria-hidden />
}

function useApps() {
  const { apps, systemDefaults, loading } = useInstalledApps()
  const added = useOpenWith((s) => s.added)
  return { apps: allApps(apps, added), systemDefaults, loading }
}

function RefreshButton() {
  const loading = useInstalledApps((s) => s.loading)
  const refresh = () => useInstalledApps.getState().load(true).catch((e) => toast.error('The applications were not read', { description: String(e) }))
  return (
    <Button type="button" variant="outline" size="sm" className="text-xs" disabled={loading} onClick={() => void refresh()}>
      <RefreshCw className={cn(loading && 'animate-spin')} />
      Refresh
    </Button>
  )
}

// Picks an application for a type of file, to open one file or as its default.
export function ChooseAppDialog({ type, external, onOpen, onClose }: {
  type: string
  // Leaves out what is built into Nemesis.
  external?: boolean
  // Absent when only the default is to be set.
  // false keeps what is on screen, as in FormDialog.
  onOpen?: (app: Chosen) => Promise<false | void>
  onClose: () => void
}) {
  const { apps, systemDefaults, loading } = useApps()
  const defaults = useOpenWith((s) => s.defaults)
  const { setDefault, add } = useOpenWith.getState()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Chosen | null>(() => (onOpen ? null : (defaults[type] ?? null)))
  const [always, setAlways] = useState(!onOpen)
  const label = typeLabel(type)

  const best = suited(type, apps, systemDefault(type, { apps, systemDefaults })?.id)
  const builtIn = isTextType(type) && !external ? [EDITOR, VIEWER] : []
  const matches = (a: Chosen) => a.name.toLowerCase().includes(query.trim().toLowerCase())
  const groups: { title: string; list: (Chosen & Partial<AppsApp>)[] }[] = [
    { title: `Recommended for ${label}`, list: [...best, ...builtIn].filter(matches) },
    { title: 'Other applications', list: apps.filter((a) => !best.includes(a)).filter(matches) },
  ]
  const browse = async () => {
    try {
      const app = await api.pickApp()
      if (!app.id) return
      if (!apps.some((a) => a.id === app.id)) add(app)
      setQuery('')
      setPicked(app)
    } catch (e) {
      toast.error('This application cannot be used', { description: String(e) })
    }
  }
  return (
    <FormDialog
      wide
      title={onOpen ? 'Choose an application' : `Default application for ${label}`}
      description={onOpen ? `To open this ${label} file.` : `Opens ${label} files when you double-click them, on this computer and on servers.`}
      action={onOpen ? 'Open' : 'Set as Default'}
      disabled={!picked || !(isBuiltIn(picked.id) || apps.some((a) => a.id === picked.id))}
      onSubmit={async () => {
        if (!picked) return false
        // First, so that a program that does not start does not become the default.
        const result = await onOpen?.(picked)
        if (always) setDefault(type, picked)
        return result
      }}
      onClose={onClose}
    >
      <div className="flex gap-2">
        <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search applications" aria-label="Search applications" spellCheck={false} className="h-8 text-xs md:text-xs" />
        <RefreshButton />
        <Button type="button" variant="outline" size="sm" className="text-xs" onClick={() => void browse()}>Browse…</Button>
      </div>
      <div role="listbox" aria-label="Applications" className="max-h-64 min-h-32 overflow-y-auto rounded-md border border-border py-1 text-xs">
        {groups.map(({ title, list }) => list.length > 0 && (
          <div key={title} role="group" aria-label={title}>
            <p className="px-3 py-1 text-[11px] font-medium text-muted-foreground">{title}</p>
            {list.map((a) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={picked?.id === a.id}
                title={a.path}
                onClick={() => setPicked(a)}
                className={cn('flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted', picked?.id === a.id && CHOSEN)}
              >
                <AppIcon id={a.id} icon={a.icon} />
                <span className="truncate">{a.name}</span>
              </button>
            ))}
          </div>
        ))}
        {groups.every(({ list }) => list.length === 0) && (
          <p className="px-3 py-6 text-center text-muted-foreground">{loading ? 'Looking for applications…' : 'No application found.'}</p>
        )}
      </div>
      {onOpen && (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={always} onChange={(e) => setAlways(e.target.checked)} />
          Always open {label} files with it
        </label>
      )}
    </FormDialog>
  )
}

export function DefaultAppsDialog({ onClose }: { onClose: () => void }) {
  const { apps, loading } = useApps()
  const defaults = useOpenWith((s) => s.defaults)
  const { removeDefault, restore } = useOpenWith.getState()
  const [text, setText] = useState('')
  const [choosing, setChoosing] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  if (choosing) return <ChooseAppDialog type={choosing} onClose={() => setChoosing(null)} />
  const type = typeFrom(text)
  const rows = Object.entries(defaults).sort(([a], [b]) => a.localeCompare(b))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Default applications</DialogTitle>
          <DialogDescription>For files on this computer and on servers. Types that are not listed open with the application your system uses, and on servers inside Nemesis.</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!type) return
            setText('')
            setChoosing(type)
          }}
        >
          <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder=".yaml or Dockerfile" aria-label="File extension" autoComplete="off" spellCheck={false} className="h-8 font-mono text-xs md:text-xs" />
          <Button type="submit" size="sm" className="text-xs" disabled={!type}>
            <Plus />
            Choose Application…
          </Button>
        </form>
        <ul aria-label="Defaults" className="max-h-72 min-h-24 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
          {rows.map(([t, chosen]) => {
            const app = apps.find((a) => a.id === chosen.id)
            const gone = !app && !isBuiltIn(chosen.id) && !loading
            return (
              <li key={t} className="flex items-center gap-2 px-3 py-1.5">
                <span className="w-28 shrink-0 truncate font-mono" title={typeLabel(t)}>{typeLabel(t)}</span>
                <AppIcon id={chosen.id} icon={app?.icon} />
                <span className="min-w-0 flex-1 truncate" title={app?.path}>
                  {app?.name ?? chosen.name}
                  {gone && <span className="ml-1.5 text-destructive">not installed</span>}
                </span>
                <Button variant="outline" size="xs" onClick={() => setChoosing(t)}>Change</Button>
                <Button variant="ghost" size="icon-xs" aria-label={`Remove the default for ${typeLabel(t)}`} title="Remove" onClick={() => removeDefault(t)}><X /></Button>
              </li>
            )
          })}
          {rows.length === 0 && <li className="px-3 py-8 text-center text-muted-foreground">You have not set any yet.</li>}
        </ul>
        <DialogFooter>
          <RefreshButton />
          <Button variant="outline" size="sm" className="text-xs" disabled={rows.length === 0} onClick={() => setAsking(true)}>Restore System Defaults</Button>
          <Button size="sm" className="text-xs" onClick={onClose}>Done</Button>
        </DialogFooter>
        {asking && (
          <ConfirmDialog title="Restore system defaults?" action="Restore" onConfirm={restore} onClose={() => setAsking(false)}>
            All default applications you chose here are removed. No application and no file changes.
          </ConfirmDialog>
        )}
      </DialogContent>
    </Dialog>
  )
}
