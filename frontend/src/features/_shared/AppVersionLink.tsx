import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { BrowserOpenURL } from '@/lib/runtime'
import { SiGithub } from './brandIcons'

const REPO_URL = 'https://github.com/SametKUM/klustr'

export function AppVersionLink() {
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    api
      .version()
      .then((v) => {
        if (!cancelled) setVersion(v)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <button
      type="button"
      onClick={() => BrowserOpenURL(REPO_URL)}
      className="inline-flex shrink-0 items-center gap-1 font-mono text-muted-foreground/80 transition-colors hover:text-foreground"
      title="Open Infrastructure on GitHub"
    >
      <SiGithub className="size-3" />
      {version && <span>Infrastructure {version}</span>}
    </button>
  )
}
