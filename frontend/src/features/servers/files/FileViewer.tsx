import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useThemeMode } from '@/features/_shared/useThemeMode'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ServersTextFile } from '@/lib/api'
import { ConfirmDialog } from '../parts'
import { imageMime, joinPath, type Place } from './fileInfo'

const Editor = lazy(() => import('@/lib/monaco').then((m) => ({ default: m.Editor })))
const BOM = '\uFEFF'

type Props = { server: Place; dir: string; name: string; onClose: () => void }

export function TextFileDialog({ server, dir, name, readOnly, onSaved, onClose }: Props & { readOnly: boolean; onSaved: () => void }) {
  const theme = useThemeMode()
  const file = joinPath(dir, name)
  const [opened, setOpened] = useState<ServersTextFile | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'discard' | 'overwrite' | null>(null)
  // The editor drops a byte order mark, which then has to be put back.
  const bom = opened?.text.startsWith(BOM) ? BOM : ''
  const dirty = opened !== null && bom + text !== opened.text

  useEffect(() => {
    let cancelled = false
    api
      .readServerTextFile(server.id, file)
      .then((got) => {
        if (cancelled) return
        setOpened(got)
        setText(got.text.startsWith(BOM) ? got.text.slice(1) : got.text)
      })
      .catch((e) => !cancelled && setError(String(e)))
    return () => {
      cancelled = true
    }
  }, [server.id, file])

  const save = async (force: boolean) => {
    if (!opened || busy || readOnly || (!dirty && !force)) return
    setBusy(true)
    setError(null)
    const content = bom + text
    try {
      const saved = await api.saveServerTextFile(server.id, file, content, { ...opened, text: '' }, force)
      setOpened({ ...saved, text: content })
      toast.success(server.id ? `Saved ${name} on ${server.name}` : `Saved ${name}`)
      onSaved()
    } catch (e) {
      if (String(e).includes('since you opened it')) setAsking('overwrite')
      else setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const saveRef = useRef(save)
  useEffect(() => {
    saveRef.current = save
  })
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return
    e.preventDefault()
    void saveRef.current(false)
  }, [])
  const close = () => {
    if (busy) return
    if (dirty) setAsking('discard')
    else onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-5xl"
        onKeyDownCapture={onKeyDown}
        // Escape closes the editor's own search box first.
        onEscapeKeyDown={(e) => (e.target as HTMLElement).closest('.monaco-editor') && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {name}
            {dirty && <span className="ml-2 text-xs font-normal text-muted-foreground">not saved</span>}
          </DialogTitle>
          <DialogDescription className="truncate">
            <span className="font-mono text-xs">{file}</span> on {server.id ? server.name : 'this computer'}
            {readOnly && ', read-only'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex h-[60vh] min-w-0 flex-col gap-2">
          {error && <ErrorBox message={error} />}
          {opened?.binary && <p className="text-sm text-muted-foreground">{server.id ? 'This is not a text file. Download it to open it.' : 'This is not a text file. Open it with another application.'}</p>}
          {!opened && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
          {opened && !opened.binary && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
              <Suspense fallback={<p className="p-3 text-sm text-muted-foreground">Loading editor…</p>}>
                <Editor
                  height="100%"
                  language={/\.ya?ml$/i.test(name) ? 'yaml' : 'plaintext'}
                  value={text}
                  onChange={(v) => setText(v ?? '')}
                  theme={theme === 'dark' ? 'vs-dark' : 'vs'}
                  options={{ minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, readOnly: readOnly || busy }}
                />
              </Suspense>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>Close</Button>
          {!readOnly && opened && !opened.binary && (
            <Button onClick={() => void save(false)} disabled={!dirty || busy} title="Ctrl/Cmd+S">
              {busy ? 'Saving…' : 'Save'}
            </Button>
          )}
        </DialogFooter>
        {asking === 'discard' && (
          <ConfirmDialog title="Close without saving?" action="Discard changes" destructive onConfirm={onClose} onClose={() => setAsking(null)}>
            Your changes to {name} are lost.
          </ConfirmDialog>
        )}
        {asking === 'overwrite' && (
          <ConfirmDialog title={`${name} was changed ${server.id ? 'on the server' : 'meanwhile'}`} action="Overwrite" destructive onConfirm={() => void save(true)} onClose={() => setAsking(null)}>
            Someone or something changed it since you opened it. Overwriting loses that change.
          </ConfirmDialog>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function ImageDialog({ server, dir, name, onClose }: Props) {
  const file = joinPath(dir, name)
  const [data, setData] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    api
      .readServerImage(server.id, file)
      .then((raw) => !cancelled && setData(raw))
      .catch((e) => !cancelled && setError(String(e)))
    return () => {
      cancelled = true
    }
  }, [server.id, file])
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription className="truncate">
            <span className="font-mono text-xs">{file}</span> on {server.id ? server.name : 'this computer'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex h-[60vh] items-center justify-center overflow-hidden rounded-md border border-border bg-muted/30">
          {error ? (
            <ErrorBox message={error} />
          ) : data === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <img
              src={`data:${imageMime(name) ?? 'image/png'};base64,${data}`}
              alt={name}
              className="max-h-full max-w-full object-contain"
              onError={() => setError('This file is not an image that can be shown.')}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
