import { useEffect, useRef } from 'react'
import { Input } from '@/components/ui/input'
import { useSSHKeys } from '@/store/sshKeys'
import { OptionSelect } from './OptionSelect'
import { LabeledField } from './parts'
import { AUTH_OPTIONS, fileName, type SignIn } from './signIn'

export function SignInFields({
  value,
  onChange,
  disabled,
}: {
  value: SignIn
  onChange: (value: SignIn) => void
  disabled?: boolean
}) {
  const keys = useSSHKeys().credentials?.filter((k) => k.added)
  const patch = (next: Partial<SignIn>) => onChange({ ...value, ...next })
  // A server can use a key that was never in the saved list.
  const selected = keys?.find((k) => k.path === value.keyPath && (k.certPath ?? '') === value.certPath)
  const unlisted = !!keys && value.keyPath !== '' && !selected
  const options = (keys ?? []).map((k) => ({ id: k.id, label: k.missing ? `${k.name} (file not found)` : k.name }))

  // The chosen key was in the list and is not any more: it was removed, maybe in
  // another window, so it must not be saved.
  const listed = useRef('')
  const chosen = `${value.keyPath}\n${value.certPath}`
  const isListed = !!selected
  useEffect(() => {
    if (isListed) listed.current = chosen
    else if (unlisted && listed.current === chosen) onChange({ ...value, keyPath: '', certPath: '', secret: '' })
  })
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
              value={selected?.id ?? ''}
              placeholder={keys ? 'Choose a saved key' : 'Loading…'}
              onChange={(id) => {
                const key = keys?.find((k) => k.id === id)
                if (key) patch({ keyPath: key.path, certPath: key.certPath, secret: '' })
              }}
              disabled={disabled || !keys}
            />
          </LabeledField>
        ))}
      {value.auth === 'key' && unlisted && (
        <p className="text-xs break-words text-muted-foreground">
          Signs in with {fileName(value.certPath || value.keyPath)} now, which is not in the saved list. It stays that way unless you choose a key.
        </p>
      )}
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
