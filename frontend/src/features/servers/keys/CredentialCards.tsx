import { Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { copyPublicKey, CREDENTIAL_ICONS, credentialKind, credentialName, credentialNote, usage, type Credential } from './credentials'

export type Layout = 'grid' | 'list'

export function CredentialCards({ credentials, selectedId, layout, onSelect }: {
  credentials: Credential[]
  selectedId: string | null
  layout: Layout
  onSelect: (id: string) => void
}) {
  return (
    <ul
      aria-label="Credentials"
      className={cn('grid', layout === 'grid' ? 'grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3' : 'gap-1.5')}
    >
      {credentials.map((k) => (
        <Card key={k.id} credential={k} selected={k.id === selectedId} layout={layout} onSelect={() => onSelect(k.id)} />
      ))}
    </ul>
  )
}

function Card({ credential, selected, layout, onSelect }: { credential: Credential; selected: boolean; layout: Layout; onSelect: () => void }) {
  const Icon = CREDENTIAL_ICONS[credential.hardware ? 'hardware' : credential.certPath ? 'certificate' : 'key']
  const note = credentialNote(credential)
  const name = credentialName(credential)
  const list = layout === 'list'
  return (
    <li
      className={cn(
        'relative rounded-lg border transition-colors',
        selected ? 'border-primary bg-primary/10' : 'border-border bg-muted/20 hover:bg-muted/50',
      )}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'flex w-full min-w-0 items-center gap-3 rounded-lg pr-11 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
          list ? 'py-2' : 'py-3',
        )}
      >
        <span className={cn('flex shrink-0 items-center justify-center rounded-md', list ? 'size-7' : 'size-9', selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
          <Icon className="size-4" aria-hidden />
        </span>
        <span className={cn('min-w-0 flex-1', list && 'flex items-center gap-4')}>
          <span className={cn('block truncate text-sm font-medium', list && 'w-1/3')} title={name}>{name}</span>
          <span className={cn('block truncate font-mono text-[11px] text-muted-foreground', list && 'w-1/3')}>{credentialKind(credential)}</span>
          <span className="flex gap-2 text-xs text-muted-foreground">
            {usage(credential)}
            {note && <span className={cn('truncate', note.tone)}>{note.text}</span>}
          </span>
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Copy the public key of ${name}`}
        title="Copy Public Key"
        className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
        onClick={() => void copyPublicKey(credential)}
      >
        <Copy />
      </Button>
    </li>
  )
}
