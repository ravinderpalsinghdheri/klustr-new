export type SignIn = { user: string; port: string; auth: string; keyPath: string; certPath: string; secret: string }

export const EMPTY_SIGN_IN: SignIn = { user: '', port: '22', auth: 'key', keyPath: '', certPath: '', secret: '' }

// A server whose key was removed signs in again only after the user chose how.
export const needsSignIn = (server: { auth: string; keyPath: string }) => server.auth === 'key' && !server.keyPath

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? ''

export const NO_SIGN_IN = 'Sign-in not set up'

export const AUTH_LABELS: Record<string, string> = {
  key: 'Private key file',
  agent: 'SSH Agent',
  password: 'Password',
}

export const AUTH_OPTIONS = Object.entries(AUTH_LABELS).map(([id, label]) => ({ id, label }))
