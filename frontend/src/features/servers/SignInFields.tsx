import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { api, type ServersLocalKey } from '@/lib/api'
import { OptionSelect } from './OptionSelect'
import { LabeledField } from './parts'
import { AUTH_OPTIONS, type SignIn } from './signIn'

export function SignInFields({
  value,
  onChange,
  disabled,
}: {
  value: SignIn
  onChange: (value: SignIn) => void
  disabled?: boolean
}) {
  const [keys, setKeys] = useState<ServersLocalKey[] | null>(null)
  const patch = (next: Partial<SignIn>) => onChange({ ...value, ...next })
  useEffect(() => {
    let cancelled = false
    api
      .listLocalSSHKeys()
      .then((list) => !cancelled && setKeys(list.filter((k) => k.added)))
      .catch(() => !cancelled && setKeys([]))
    return () => {
      cancelled = true
    }
  }, [])
  // A server can use a key that is not, or no longer, in the saved list.
  const selected = keys?.find((k) => k.path === value.keyPath)
  const unlisted = keys !== null && value.keyPath !== '' && !selected
  const options = (keys ?? []).map((k) => ({ id: k.path, label: k.missing ? `${k.name} (file not found)` : k.name }))
  if (unlisted) options.push({ id: value.keyPath, label: 'Current key, not in the saved list' })
  const asksSecret = value.auth === 'password' || (value.auth === 'key' && (unlisted || selected?.encrypted))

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
        <OptionSelect
          label="Sign in with"
          className="w-full"
          options={AUTH_OPTIONS}
          value={value.auth}
          onChange={(auth) => patch({ auth, secret: '' })}
          disabled={disabled}
        />
      </LabeledField>
      {value.auth === 'key' &&
        (keys?.length === 0 && !unlisted ? (
          <p className="text-xs text-muted-foreground">
            No saved SSH keys available. Please add a key from Keys and access.
          </p>
        ) : (
          <LabeledField label="Saved key">
            <OptionSelect
              label="Saved key"
              className="w-full"
              options={options}
              value={value.keyPath}
              placeholder={keys ? 'Choose a saved key' : 'Loading…'}
              onChange={(keyPath) => patch({ keyPath, secret: '' })}
              disabled={disabled || !keys}
            />
          </LabeledField>
        ))}
      {asksSecret && (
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
