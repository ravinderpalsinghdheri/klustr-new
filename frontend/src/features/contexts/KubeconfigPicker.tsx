import { lazy, Suspense, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useThemeMode } from '@/features/_shared/useThemeMode'
import {
  api,
  type KubeconfigCandidate,
  type KubeconfigInspection,
  type KubeconfigSource,
} from '@/lib/api'
import { ErrorBox } from './ErrorBox'

const Editor = lazy(() => import('@/lib/monaco').then((m) => ({ default: m.Editor })))

export type KubeconfigChoice = { source: KubeconfigSource; context: KubeconfigCandidate }

type SourceMode = 'file' | 'paste'

function initialContext(inspection: KubeconfigInspection): KubeconfigCandidate | null {
  const usable = inspection.contexts.filter((c) => !c.problem)
  return usable.find((c) => c.name === inspection.currentContext) ?? usable[0] ?? null
}

// Picks one context out of a kubeconfig that was selected or pasted, and
// reports null until it is valid. replacing names the cluster it is meant for.
export function KubeconfigPicker({
  replacing = '',
  onChange,
  disabled,
}: {
  replacing?: string
  onChange: (choice: KubeconfigChoice | null) => void
  disabled: boolean
}) {
  const theme = useThemeMode()
  const [mode, setMode] = useState<SourceMode>('file')
  const [path, setPath] = useState('')
  const [content, setContent] = useState('')
  const [selected, setSelected] = useState<KubeconfigCandidate | null>(null)

  const select = (source: KubeconfigSource, context: KubeconfigCandidate | null) => {
    setSelected(context)
    onChange(context && { source, context })
  }

  const inspect = useMutation({
    mutationFn: (source: KubeconfigSource) => api.inspectKubeconfig(source, replacing),
    onSuccess: (result, source) => select(source, initialContext(result)),
  })

  const reset = () => {
    inspect.reset()
    setSelected(null)
    onChange(null)
  }

  const browse = useMutation({
    mutationFn: api.pickKubeconfigFile,
    onSuccess: (picked) => {
      if (!picked) return
      setPath(picked)
      reset()
      inspect.mutate({ path: picked, content: '' })
    },
  })

  const inspection = inspect.data
  const error = browse.error ?? inspect.error

  return (
    <>
      <Tabs
        value={mode}
        onValueChange={(next) => {
          setMode(next as SourceMode)
          setPath('')
          setContent('')
          reset()
          browse.reset()
        }}
      >
        <TabsList>
          <TabsTrigger value="file" disabled={disabled}>Select file</TabsTrigger>
          <TabsTrigger value="paste" disabled={disabled}>Paste content</TabsTrigger>
        </TabsList>
        <TabsContent value="file" className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => browse.mutate()}
            disabled={disabled || browse.isPending}
          >
            <FolderOpen />
            Browse…
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={path}>
            {path || 'No file selected'}
          </span>
        </TabsContent>
        <TabsContent value="paste" className="flex flex-col items-start gap-2">
          <div className="h-44 w-full overflow-hidden rounded-md border border-border">
            <Suspense
              fallback={<div className="p-3 text-xs text-muted-foreground">Loading editor…</div>}
            >
              <Editor
                height="100%"
                language="yaml"
                value={content}
                onChange={(value) => {
                  setContent(value ?? '')
                  reset()
                }}
                theme={theme === 'dark' ? 'vs-dark' : 'vs-light'}
                options={{
                  ariaLabel: 'Kubeconfig YAML',
                  readOnly: disabled,
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  fontSize: 12,
                }}
              />
            </Suspense>
          </div>
          {!inspection && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => inspect.mutate({ path: '', content })}
              disabled={disabled || !content.trim() || inspect.isPending}
            >
              Validate
            </Button>
          )}
        </TabsContent>
      </Tabs>

      {error && <ErrorBox message={String(error)} />}

      {inspection && (
        <ContextChoice
          contexts={inspection.contexts}
          selected={selected}
          onSelect={(context) => select(inspect.variables!, context)}
          disabled={disabled}
        />
      )}

      {selected?.execCommand && (
        <Notice>
          Connecting runs this command from the kubeconfig. Continue only if you trust it.
          <code className="mt-1 block break-all font-mono text-[11px]">{selected.execCommand}</code>
        </Notice>
      )}
      {selected?.insecure && (
        <Notice>
          This kubeconfig turns off TLS certificate checks, so the server&apos;s identity is not
          verified.
        </Notice>
      )}
    </>
  )
}

function ContextChoice({
  contexts,
  selected,
  onSelect,
  disabled,
}: {
  contexts: KubeconfigCandidate[]
  selected: KubeconfigCandidate | null
  onSelect: (context: KubeconfigCandidate) => void
  disabled: boolean
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5" disabled={disabled}>
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        {contexts.length === 1 ? 'Context' : `Context to use (${contexts.length} in this kubeconfig)`}
      </legend>
      <div className="max-h-44 overflow-y-auto rounded-md border border-border">
        {contexts.map((c) => (
          <label
            key={c.name}
            className="flex items-start gap-2 border-b border-border/60 px-3 py-2 text-sm last:border-b-0 has-enabled:cursor-pointer has-enabled:hover:bg-muted/50"
          >
            <input
              type="radio"
              name="kubeconfig-context"
              className="mt-1 accent-primary"
              checked={selected?.name === c.name}
              disabled={!!c.problem}
              onChange={() => onSelect(c)}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={c.name}>{c.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {c.server || 'no server'}
              </span>
              {c.problem && (
                <span className="block break-words text-xs text-destructive">{c.problem}</span>
              )}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
      <div className="min-w-0">{children}</div>
    </div>
  )
}
