import { useUIStore, type Workspace } from '@/store/ui'
import { SegmentedSwitch } from './SegmentedSwitch'

const OPTIONS: { id: Workspace; label: string }[] = [
  { id: 'cluster', label: 'Cluster' },
  { id: 'servers', label: 'Servers' },
  { id: 'databases', label: 'Databases' },
]

export function WorkspaceSwitch() {
  const workspace = useUIStore((s) => s.workspace)
  const setWorkspace = useUIStore((s) => s.setWorkspace)
  return <SegmentedSwitch label="Workspace" options={OPTIONS} value={workspace} onChange={setWorkspace} />
}
