import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { BadgeCheck, Copy, Eye, EyeOff, Fingerprint, FolderOpen, KeyRound, ServerCog, Usb, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ErrorBox } from '@/features/contexts/ErrorBox'
import { api, type ServersKeySupport } from '@/lib/api'
import { cn } from '@/lib/utils'
import { HEALTH_TEXT } from '../health'
import { OptionSelect } from '../OptionSelect'
import { LabeledField } from '../parts'
import { SegmentedSwitch } from '../SegmentedSwitch'
import { CertificateFacts, Fact, Facts } from './CredentialDialogs'
import { copyPublicKey, credentialName, usage, type Credential } from './credentials'

type Category = 'ssh' | 'certificate' | 'hello' | 'fido2'
const CATEGORIES: { id: Category; title: string; about: string; icon: LucideIcon }[] = [
  { id: 'ssh', title: 'SSH Key', about: 'Create one or use a file', icon: KeyRound },
  { id: 'certificate', title: 'Certificate', about: 'Signed SSH certificate', icon: BadgeCheck },
  { id: 'hello', title: 'Windows Hello', about: 'Windows only', icon: Fingerprint },
  { id: 'fido2', title: 'FIDO2', about: 'Hardware security key', icon: Usb },
]
const KEY_TYPES = [
  { id: 'ed25519', label: 'ed25519 (recommended)' },
  { id: 'rsa', label: 'rsa, 4096 bits (for older servers)' },
]

type FormProps = { onAdded: (id?: string) => void; onClose: () => void }

export function AddCredentialDialog({ credentials, onAdded, onAssign, onClose }: FormProps & {
  credentials: Credential[]
  // Goes on to the servers with a key that was just made.
  onAssign: (credential: Credential) => void
}) {
  const [category, setCategory] = useState<Category>('ssh')
  const [mode, setMode] = useState<'new' | 'file'>('new')
  const [made, setMade] = useState<Credential | null>(null)
  const form = { onAdded, onClose }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="flex-row items-center gap-3 border-b border-border px-5 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <KeyRound className="size-4" aria-hidden />
          </span>
          <div className="grid gap-1 pr-6">
            <DialogTitle>Add Credential</DialogTitle>
            <DialogDescription>Store your credentials to access your servers quickly and securely.</DialogDescription>
          </div>
        </DialogHeader>
        <div className="grid min-h-0 min-w-0 grid-cols-[14.5rem_minmax(0,1fr)]">
          <nav aria-label="Credential type" className="flex flex-col gap-1 border-r border-border p-3">
            {CATEGORIES.map(({ id, title, about, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={category === id}
                onClick={() => {
                  setCategory(id)
                  setMade(null)
                }}
                className={cn(
                  'flex items-center gap-3 rounded-md border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  category === id ? 'border-primary bg-primary/15' : 'border-transparent hover:bg-muted/50',
                  id === 'hello' && category !== id && 'opacity-60',
                )}
              >
                <Icon className={cn('size-4 shrink-0', category === id ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">{about}</span>
                </span>
              </button>
            ))}
          </nav>
          <div className="flex h-[31rem] max-h-[calc(100vh-9rem)] min-w-0 flex-col">
            {made ? (
              <MadeKey credential={made} onAssign={() => onAssign(made)} onClose={onClose} />
            ) : category === 'ssh' ? (
              <>
                <div className="flex px-5 pt-4">
                  <SegmentedSwitch
                    label="SSH key"
                    options={[{ id: 'new', label: 'Generate New' }, { id: 'file', label: 'Use Existing File' }]}
                    value={mode}
                    onChange={setMode}
                  />
                </div>
                {mode === 'new' ? (
                  <GenerateForm
                    onClose={onClose}
                    onAdded={onAdded}
                    onMade={(key) => {
                      setMade(key)
                      onAdded(key.id)
                    }}
                  />
                ) : (
                  <FileForm {...form} />
                )}
              </>
            ) : category === 'certificate' ? (
              <CertificateForm {...form} />
            ) : (
              <Support category={category} credentials={credentials} onClose={onClose} />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Form({ action, disabled, onSubmit, onClose, children }: {
  action: string
  disabled: boolean
  onSubmit: () => Promise<unknown>
  onClose: () => void
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (e.target !== e.currentTarget || busy || disabled) return
    setBusy(true)
    setError('')
    try {
      await onSubmit()
    } catch (problem) {
      setError(String(problem))
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {children}
        {error && <ErrorBox message={error} />}
      </div>
      <Footer>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" disabled={busy || disabled}>
          {busy && <Spinner />}
          {action}
        </Button>
      </Footer>
    </form>
  )
}

const Footer = ({ children }: { children: ReactNode }) => (
  <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">{children}</div>
)

export function PassphraseField({ label, note, placeholder, value, onChange }: {
  label: string
  note?: string
  placeholder?: string
  value: string
  onChange: (value: string) => void
}) {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <LabeledField label={label} note={note}>
        <Input type={shown ? 'text' : 'password'} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} className="pr-9" />
      </LabeledField>
      <button
        type="button"
        aria-label={shown ? 'Hide passphrase' : 'Show passphrase'}
        aria-pressed={shown}
        onClick={() => setShown(!shown)}
        className="absolute top-[1.55rem] right-1.5 rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

function FileField({ label, value, placeholder, pick, onChange }: {
  label: string
  value: string
  placeholder: string
  pick: () => Promise<string>
  onChange: (path: string) => void
}) {
  const browse = () =>
    pick()
      .then((path) => path && onChange(path))
      .catch((e) => toast.error('Could not open the file picker', { description: String(e) }))
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <LabeledField label={label}>
          <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} className="font-mono text-xs md:text-xs" />
        </LabeledField>
      </div>
      <Button type="button" variant="outline" aria-label={`Browse for the ${label.toLowerCase()}`} onClick={() => void browse()}>
        <FolderOpen />
        Browse
      </Button>
    </div>
  )
}

// Answers for an input that is still being typed; one that is overtaken is dropped.
function useAnswer<T>(key: string, ask: () => Promise<T>): { value: T | null; error: string } {
  const [answer, setAnswer] = useState<{ key: string; value: T | null; error: string }>({ key: '', value: null, error: '' })
  useEffect(() => {
    if (!key) return
    let left = false
    const timer = setTimeout(() => {
      ask()
        .then((value) => !left && setAnswer({ key, value, error: '' }))
        .catch((e) => !left && setAnswer({ key, value: null, error: String(e) }))
    }, 250)
    return () => {
      left = true
      clearTimeout(timer)
    }
    // key stands for everything ask depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return answer.key === key && key ? answer : { value: null, error: '' }
}

function GenerateForm({ onMade, onClose }: FormProps & { onMade: (key: Credential) => void }) {
  const [name, setName] = useState('')
  const [type, setType] = useState('ed25519')
  const [passphrase, setPassphrase] = useState('')
  const { value: destination } = useAnswer(name.trim(), () => api.newSSHKeyDestination(name))
  return (
    <Form
      action="Generate Key"
      disabled={!name.trim() || !!destination?.problem}
      onSubmit={async () => onMade(await api.generateSSHKey(name, type, passphrase))}
      onClose={onClose}
    >
      <LabeledField label="Key Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Production-Key" autoFocus spellCheck={false} />
      </LabeledField>
      <p className="-mt-2 text-xs break-words text-muted-foreground" aria-live="polite">
        {destination?.problem ? (
          <span className="text-destructive">{destination.problem}</span>
        ) : (
          <>Saved as <span className="font-mono text-[11px]">{destination?.path || '~/.ssh/production_key'}</span></>
        )}
      </p>
      <LabeledField label="Key Type">
        <OptionSelect label="Key Type" className="w-full" options={KEY_TYPES} value={type} onChange={setType} />
      </LabeledField>
      <PassphraseField
        label="Passphrase (optional)"
        placeholder="At least 5 characters"
        note="It protects the key file and is not saved. If you forget it, the key cannot be used."
        value={passphrase}
        onChange={setPassphrase}
      />
    </Form>
  )
}

function MadeKey({ credential, onAssign, onClose }: { credential: Credential; onAssign: () => void; onClose: () => void }) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        <p role="status" className={cn('text-sm font-medium', HEALTH_TEXT.online)}>{credentialName(credential)} is ready.</p>
        <Facts>
          <Fact label="Private key file" mono>{credential.path}</Fact>
          <Fact label="Type" mono>{credential.type}{credential.bits > 0 && `, ${credential.bits} bits`}</Fact>
          <Fact label="Fingerprint" mono>{credential.fingerprint}</Fact>
          <Fact label="Public key" mono>{credential.publicKey}</Fact>
        </Facts>
        <p className="text-xs text-muted-foreground">Back up the private key file. Nemesis keeps no copy of it.</p>
      </div>
      <Footer>
        <Button variant="outline" onClick={() => void copyPublicKey(credential)}>
          <Copy />
          Copy Public Key
        </Button>
        <Button variant="outline" onClick={onAssign}>
          <ServerCog />
          Add to Servers
        </Button>
        <Button onClick={onClose}>Done</Button>
      </Footer>
    </>
  )
}

// What the chosen files hold, before they are added.
function Preview({ found, error }: { found: Credential | null; error: string }) {
  if (error) return <p role="alert" className="text-xs break-words text-destructive">{error}</p>
  if (!found) return null
  return (
    <div className="grid gap-2 rounded-md border border-border p-3">
      <Facts>
        <Fact label="Type" mono>{found.type}{found.bits > 0 && `, ${found.bits} bits`}</Fact>
        <Fact label="Fingerprint" mono>{found.fingerprint}</Fact>
        {found.encrypted && <Fact label="Passphrase">The key has one</Fact>}
        {found.certificate && <CertificateFacts certificate={found.certificate} />}
      </Facts>
      {found.exposed && <p className={cn('text-xs', HEALTH_TEXT.warning)}>Other users of this computer can read this key file.</p>}
      {found.bits > 0 && found.bits < 2048 && <p className={cn('text-xs', HEALTH_TEXT.warning)}>This key is short. Many servers refuse it.</p>}
    </div>
  )
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? ''

function FileForm({ onAdded, onClose }: FormProps) {
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const { value: found, error } = useAnswer(path.trim() && `${path}\n${passphrase}`, () => api.inspectSSHKey(path, '', passphrase))
  return (
    <Form
      action="Add Key"
      disabled={!path.trim()}
      onSubmit={async () => {
        await api.addLocalSSHKey(name, path, passphrase)
        onAdded(found?.id)
        onClose()
      }}
      onClose={onClose}
    >
      <FileField label="Private Key File" value={path} placeholder="/home/me/keys/prod.pem" pick={api.pickPrivateKeyFile} onChange={setPath} />
      <Preview found={found} error={error} />
      <LabeledField label="Key Name" note="The name shown in Nemesis. Your file is not changed.">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={baseName(path) || 'Production key'} />
      </LabeledField>
      <PassphraseField
        label="Passphrase (only if the key has one)"
        note="Used once to read the public key. It is not saved."
        value={passphrase}
        onChange={setPassphrase}
      />
    </Form>
  )
}

function CertificateForm({ onAdded, onClose }: FormProps) {
  const [certPath, setCertPath] = useState('')
  const [typedKey, setTypedKey] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [passphrase, setPassphrase] = useState('')
  // ssh-keygen puts the certificate of id_x into id_x-cert.pub.
  const keyPath = typedKey ?? (certPath.endsWith('-cert.pub') ? certPath.slice(0, -'-cert.pub'.length) : '')
  const { value: found, error } = useAnswer(certPath.trim() && keyPath.trim() && `${certPath}\n${keyPath}\n${passphrase}`, () =>
    api.inspectSSHKey(keyPath, certPath, passphrase),
  )
  return (
    <Form
      action="Add Certificate"
      disabled={!certPath.trim() || !keyPath.trim()}
      onSubmit={async () => {
        await api.addSSHCertificate(name, certPath, keyPath, passphrase)
        onAdded(found?.id)
        onClose()
      }}
      onClose={onClose}
    >
      <p className="text-xs text-muted-foreground">An SSH user certificate that your certificate authority signed. TLS certificates are something else.</p>
      <FileField label="Certificate File" value={certPath} placeholder="/home/me/.ssh/id_ed25519-cert.pub" pick={api.pickSSHCertificateFile} onChange={setCertPath} />
      <FileField label="Private Key File" value={keyPath} placeholder="/home/me/.ssh/id_ed25519" pick={api.pickPrivateKeyFile} onChange={setTypedKey} />
      <Preview found={found} error={error} />
      <LabeledField label="Certificate Name" note="The name shown in Nemesis. Your files are not changed.">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={baseName(certPath) || 'Work certificate'} />
      </LabeledField>
      <PassphraseField
        label="Passphrase (only if the key has one)"
        note="Used once to read the public key. It is not saved."
        value={passphrase}
        onChange={setPassphrase}
      />
    </Form>
  )
}

function Support({ category, credentials, onClose }: { category: 'hello' | 'fido2'; credentials: Credential[]; onClose: () => void }) {
  const [support, setSupport] = useState<ServersKeySupport | null>(null)
  useEffect(() => {
    let left = false
    api.localSSHKeySupport().then((s) => !left && setSupport(s)).catch(console.error)
    return () => {
      left = true
    }
  }, [])
  const keys = credentials.filter((k) => k.hardware)
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
        {category === 'hello' ? (
          <>
            <p className="font-medium">Not available {support?.os === 'windows' ? 'in this version' : 'on this system'}</p>
            <p className="text-muted-foreground">
              Windows Hello exists only on Windows, and Nemesis cannot sign in to SSH servers with it yet. It also makes no key file that could
              be used elsewhere. Use an SSH key with a passphrase instead.
            </p>
          </>
        ) : (
          <>
            <p className="font-medium">Works through the SSH agent only</p>
            <p className="text-muted-foreground">
              Nemesis cannot make a FIDO2 key itself yet. A key made with OpenSSH works once it is in the SSH agent: choose SSH Agent as the
              sign-in of the server. Nemesis never asks for or saves the PIN of the device.
            </p>
            <Facts>
              <Fact label="Device">
                {support === null ? '…' : support.securityKeys < 0 ? 'Not known on this system' : support.securityKeys === 0 ? 'None plugged in' : `${support.securityKeys} plugged in`}
              </Fact>
              <Fact label="SSH agent">{support === null ? '…' : support.agent ? 'Running' : 'Not running'}</Fact>
              <Fact label="Make a key" mono>ssh-keygen -t ed25519-sk</Fact>
              <Fact label="Load it" mono>ssh-add ~/.ssh/id_ed25519_sk</Fact>
            </Facts>
            {keys.map((k) => (
              <div key={k.id} className="rounded-md border border-border p-3">
                <Facts>
                  <Fact label="Name">{credentialName(k)}</Fact>
                  <Fact label="Algorithm" mono>{k.type}</Fact>
                  <Fact label="Fingerprint" mono>{k.fingerprint}</Fact>
                  <Fact label="SSH agent">{k.inAgent ? 'Holds this key' : 'Does not hold it'}</Fact>
                  <Fact label="Servers">{usage(k)}</Fact>
                  <Fact label="Public key" mono>{k.publicKey}</Fact>
                </Facts>
              </div>
            ))}
          </>
        )}
      </div>
      <Footer>
        <Button variant="outline" onClick={onClose}>Close</Button>
      </Footer>
    </>
  )
}
