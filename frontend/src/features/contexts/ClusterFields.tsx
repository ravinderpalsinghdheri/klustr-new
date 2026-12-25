import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useUIStore, MAX_TAGS_PER_CONTEXT } from '@/store/ui'
import { BUILT_IN_TAG_ORDER, resolveTagMeta } from './contextTagMeta'
import { NewTagForm } from './ContextTagPicker'

export type ClusterFieldValues = {
  displayName: string
  contextName: string
  tags: string[]
}

export function ClusterFields({
  value,
  onChange,
  contextNameLocked,
  displayNameTaken,
  disabled,
}: {
  value: ClusterFieldValues
  onChange: (value: ClusterFieldValues) => void
  contextNameLocked?: string | null
  displayNameTaken: boolean
  disabled?: boolean
}) {
  return (
    <>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Cluster name</span>
        <Input
          value={value.displayName}
          onChange={(e) => onChange({ ...value, displayName: e.target.value })}
          placeholder={value.contextName}
          maxLength={80}
          aria-invalid={displayNameTaken}
          disabled={disabled}
        />
        {displayNameTaken ? (
          <span className="text-[11px] text-destructive">Another cluster already uses this name.</span>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            Shown throughout Klustr. Leave empty to use the context name.
          </span>
        )}
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Context name</span>
        <Input
          value={value.contextName}
          onChange={(e) => onChange({ ...value, contextName: e.target.value })}
          className="font-mono text-xs md:text-xs"
          disabled={disabled || !!contextNameLocked}
        />
        {contextNameLocked && (
          <span className="text-[11px] text-muted-foreground">{contextNameLocked}</span>
        )}
      </label>
      <TagChooser
        value={value.tags}
        onChange={(tags) => onChange({ ...value, tags })}
        disabled={disabled}
      />
    </>
  )
}

function TagChooser({
  value,
  onChange,
  disabled,
}: {
  value: string[]
  onChange: (tags: string[]) => void
  disabled?: boolean
}) {
  const customTags = useUIStore((s) => s.customTags)
  const [creating, setCreating] = useState(false)
  const atLimit = value.length >= MAX_TAGS_PER_CONTEXT
  const ids = [
    ...BUILT_IN_TAG_ORDER,
    ...Object.keys(customTags).sort((a, b) =>
      customTags[a].label.localeCompare(customTags[b].label),
    ),
  ]
  return (
    <div role="group" aria-label="Tags" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className="font-medium">Tags</span>
        <span className="text-[10px]">
          {value.length}/{MAX_TAGS_PER_CONTEXT}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {ids.map((id) => {
          const meta = resolveTagMeta(id, customTags)
          if (!meta) return null
          const selected = value.includes(id)
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected}
              disabled={disabled || (!selected && atLimit)}
              onClick={() => onChange(selected ? value.filter((t) => t !== id) : [...value, id])}
              className={[
                'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors disabled:opacity-50',
                selected ? meta.badgeClass : 'border-border text-muted-foreground hover:bg-muted',
              ].join(' ')}
            >
              <span aria-hidden className={`size-2 rounded-full ${meta.dotClass}`} />
              {meta.label}
            </button>
          )
        })}
        {!creating && (
          <button
            type="button"
            disabled={disabled || atLimit}
            onClick={() => setCreating(true)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-muted-foreground/40 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            <Plus className="size-3" />
            New tag
          </button>
        )}
      </div>
      {creating && (
        <div className="rounded-md border border-border">
          <NewTagForm
            onCreated={(id) => {
              onChange([...value, id])
              setCreating(false)
            }}
            onCancel={() => setCreating(false)}
          />
        </div>
      )}
    </div>
  )
}
