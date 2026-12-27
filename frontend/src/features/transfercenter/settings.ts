import { getTheme } from '@/features/_shared/themes'
import { useUIStore } from '@/store/ui'
import { applyThemeClasses, readGlobalReadOnly, readSavedThemeId, systemThemeId } from '@/store/ui.persistence'

// The theme and read-only mode are chosen in the main window.
export function followSettings() {
  const read = () => {
    const themeId = readSavedThemeId() ?? systemThemeId()
    const globalReadOnly = readGlobalReadOnly()
    const now = useUIStore.getState()
    if (now.themeId === themeId && now.globalReadOnly === globalReadOnly) return
    applyThemeClasses(getTheme(themeId))
    useUIStore.setState({ themeId, globalReadOnly })
  }
  window.addEventListener('storage', read)
  window.addEventListener('focus', read)
}
