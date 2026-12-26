import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { formatTimestamp } from '@/lib/time'
import type { ServerTask } from '@/store/servers'
import { HEALTH_TEXT } from './health'
import { SectionHeading } from './parts'

const STATE: Record<string, { label: string; className: string }> = {
  running: { label: 'Running', className: HEALTH_TEXT.warning },
  succeeded: { label: 'Succeeded', className: HEALTH_TEXT.online },
  failed: { label: 'Failed', className: HEALTH_TEXT.offline },
}

export function TaskList({ title, tasks }: { title: string; tasks: ServerTask[] }) {
  if (tasks.length === 0) return null
  return (
    <section aria-label={title} className="max-h-[45%] shrink-0 overflow-y-auto border-t border-border">
      <SectionHeading className="sticky top-0 bg-background px-4 py-2">{title}</SectionHeading>
      {tasks.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
    </section>
  )
}

function TaskRow({ task }: { task: ServerTask }) {
  const [toggled, setToggled] = useState<boolean | null>(null)
  // Follows running work, and stays open where something went wrong.
  const open = toggled ?? task.state !== 'succeeded'
  const boxRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [task.output, open])
  const state = STATE[task.state] ?? STATE.running
  return (
    <div className="border-t border-border px-4 py-1.5 text-xs">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setToggled(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronRight className={`size-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className="truncate font-medium">{task.title}</span>
          <span className="truncate text-muted-foreground">{task.serverName}</span>
          <span className={`ml-auto shrink-0 ${state.className}`}>{state.label}</span>
          <span className="shrink-0 text-muted-foreground">{formatTimestamp(task.startedAt)}</span>
        </button>
        {task.state === 'running' && task.canCancel && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => api.cancelServerTask(task.id).catch((e) => toast.error('Could not stop it', { description: String(e) }))}
          >
            Stop
          </Button>
        )}
      </div>
      {open && (task.output || task.error) && (
        <pre
          ref={boxRef}
          className="allow-select mt-1.5 max-h-56 overflow-auto rounded border border-border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-words"
        >
          {task.output}
          {task.error && <span className="text-destructive">{task.error}</span>}
        </pre>
      )}
    </div>
  )
}
