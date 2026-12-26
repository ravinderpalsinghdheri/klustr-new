export type SignIn = { user: string; port: string; auth: string; keyPath: string; secret: string }

export const EMPTY_SIGN_IN: SignIn = { user: '', port: '22', auth: 'key', keyPath: '', secret: '' }

export const AUTH_LABELS: Record<string, string> = {
  key: 'Private key file',
  agent: 'SSH Agent',
  password: 'Password',
}

export const AUTH_OPTIONS = Object.entries(AUTH_LABELS).map(([id, label]) => ({ id, label }))
