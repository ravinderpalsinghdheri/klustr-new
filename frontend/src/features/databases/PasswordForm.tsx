import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useDatabasesStore } from '@/store/databases'
import { dbApi, type Instance } from './api'

export function PasswordForm({ instance }: { instance: Instance }) {
  const [password, setPassword] = useState('')
  const save = useMutation({
    mutationFn: () => dbApi.save(instance, password, true),
    onSuccess: () => {
      setPassword('')
      return useDatabasesStore.getState().load()
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <Input
        type="password"
        autoComplete="off"
        aria-label={`Password for ${instance.user || 'the database'}`}
        placeholder={instance.user ? `Password for ${instance.user}` : 'Password'}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className="h-8 w-64"
      />
      <Button type="submit" size="sm" disabled={!password || save.isPending}>
        {save.isPending && <Spinner />} Sign in
      </Button>
      {save.error && <span className="text-xs text-destructive">{String(save.error)}</span>}
    </form>
  )
}
