import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, type ServersLocalKey } from '@/lib/api'
import { LabeledField, selectClass } from './parts'
import { AUTH_LABELS, type SignIn } from './signIn'

export function SignInFields({
  value,
  onChange,
  disabled,
}: {
  value: SignIn
  onChange: (value: SignIn) => void
  disabled?: boolean
}) {
  const [keys, setKeys] = useState<ServersLocalKey[]>([])
  const patch = (next: Partial<SignIn>) => onChange({ ...value, ...next })
  useEffect(() => {
    let cancelled = false
    api
      .listLocalSSHKeys()
      .then((list) => !cancelled && setKeys(list.filter((k) => k.path)))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  const browse = () =>
    api
      .pickPrivateKeyFile()
      .then((path) => path && patch({ keyPath: path }))
      .catch(() => {})

  return (
    <>
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <LabeledField label="User">
          <Input
            value={value.user}
            onChange={(e) => patch({ user: e.target.value })}
            placeholder="ubuntu"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            className="font-mono text-xs md:text-xs"
          />
        </LabeledField>
        <LabeledField label="Port">
          <Input
            value={value.port}
            onChange={(e) => patch({ port: e.target.value.replace(/\D/g, '') })}
            inputMode="numeric"
            disabled={disabled}
            className="font-mono text-xs md:text-xs"
          />
        </LabeledField>
      </div>
      <LabeledField label="Sign in with">
        <select
          value={value.auth}
          onChange={(e) => patch({ auth: e.target.value, secret: '' })}
          disabled={disabled}
          className={selectClass}
        >
          {Object.entries(AUTH_LABELS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </LabeledField>
      {value.auth === 'key' && (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <LabeledField label="Private key">
              <Input
                value={value.keyPath}
                onChange={(e) => patch({ keyPath: e.target.value })}
                list="local-ssh-keys"
                placeholder="~/.ssh/id_ed25519"
                spellCheck={false}
                disabled={disabled}
                className="font-mono text-xs md:text-xs"
              />
            </LabeledField>
            <datalist id="local-ssh-keys">
              {keys.map((k) => (
                <option key={k.path} value={k.path} />
              ))}
            </datalist>
          </div>
          <Button type="button" variant="outline" onClick={browse} disabled={disabled}>
            <FolderOpen />
            Browse
          </Button>
        </div>
      )}
      {value.auth !== 'agent' && (
        <LabeledField
          label={value.auth === 'password' ? 'Password' : 'Key passphrase, if it has one'}
          note="Kept in memory until you quit. It is never saved to disk."
        >
          <Input
            type="password"
            value={value.secret}
            onChange={(e) => patch({ secret: e.target.value })}
            autoComplete="off"
            disabled={disabled}
          />
        </LabeledField>
      )}
    </>
  )
}
