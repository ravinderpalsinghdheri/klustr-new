export type MongoUri = {
  kind: 'standard' | 'srv'
  user: string
  password: string
  // Without the account.
  rest: string
  hosts: string[]
  atlas: boolean
  tls: boolean
}

export const URI_KIND = { standard: 'MongoDB Standard URI', srv: 'MongoDB SRV URI (Atlas / DNS SRV)' }

export function uriKind(text: string): MongoUri['kind'] | null {
  const uri = text.trim()
  if (uri.startsWith('mongodb+srv://')) return 'srv'
  return uri.startsWith('mongodb://') ? 'standard' : null
}

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

// Takes the account out, so that the password is not left on the screen. The
// backend reads the URI itself and has the last word on whether it is valid.
export function readUri(text: string): MongoUri | null {
  const kind = uriKind(text)
  if (!kind) return null
  const uri = text.trim()
  const scheme = uri.slice(0, uri.indexOf('://') + 3)
  const [main, ...options] = uri.slice(scheme.length).split('?')
  const query = options.join('?')
  // The last one, as people forget to encode an @ in a password.
  const at = main.lastIndexOf('@')
  const account = main.slice(0, Math.max(at, 0))
  const colon = account.indexOf(':')
  const password = colon < 0 ? '' : decoded(account.slice(colon + 1))
  const place = main.slice(at + 1)
  const hosts = place.split('/')[0].split(',').filter(Boolean)
  const tls = /(?:^|[&;])(?:tls|ssl)=(\w+)/i.exec(query)?.[1]
  return {
    kind,
    user: decoded(colon < 0 ? account : account.slice(0, colon)),
    // Atlas hands its URI out with <db_password> in it.
    password: /^<.*>$/.test(password) ? '' : password,
    rest: scheme + place + (query && `?${query}`),
    hosts,
    atlas: !!hosts[0]?.toLowerCase().replace(/:\d+$/, '').endsWith('.mongodb.net'),
    tls: tls ? tls === 'true' : kind === 'srv',
  }
}
