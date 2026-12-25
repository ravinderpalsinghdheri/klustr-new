import { useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { ProviderIcon } from '@/features/_shared/providerIcons'
import type { ContextInfo } from '@/lib/api'

export function ContextPickList({
  contexts,
  selected,
  onToggle,
}: {
  contexts: ContextInfo[]
  selected: ReadonlySet<string>
  onToggle: (name: string) => void
}) {
  const [filter, setFilter] = useState('')
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return contexts
    return contexts.filter((c) => c.name.toLowerCase().includes(q))
  }, [contexts, filter])

  return (
    <>
      <Input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter contexts…"
        className="h-8"
      />
      <ul className="max-h-72 overflow-y-auto rounded-md border border-border">
        {filtered.length === 0 && (
          <li className="px-3 py-2 text-xs text-muted-foreground">No contexts match.</li>
        )}
        {filtered.map((c) => (
          <li
            key={c.name}
            onClick={() => onToggle(c.name)}
            className="flex cursor-pointer items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-b-0 hover:bg-muted/50"
          >
            <CheckboxBox checked={selected.has(c.name)} />
            <ProviderIcon context={c} className="size-3.5 shrink-0" />
            <span className="truncate" title={c.name}>{c.name}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function CheckboxBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={[
        'inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] border transition-colors',
        checked
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-muted-foreground/40 bg-transparent',
      ].join(' ')}
    >
      {checked && (
        <svg
          viewBox="0 0 12 12"
          className="size-3"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="2.5 6.5 5 9 9.5 3.5" />
        </svg>
      )}
    </span>
  )
}
