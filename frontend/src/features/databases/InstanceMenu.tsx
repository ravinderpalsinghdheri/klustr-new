import { useState } from 'react'
import { MoreHorizontal, Pause, Pencil, Play, RefreshCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/features/servers/parts'
import { attempt } from './actions'
import { dbApi, type Instance } from './api'
import { DatabaseDialog } from './DatabaseDialog'

export function InstanceMenu({ instance }: { instance: Instance }) {
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null)
  return (
    // The row opens the details on a click.
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={`Actions for ${instance.name}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem disabled={instance.paused} onSelect={() => void attempt('Could not refresh', dbApi.refresh(instance.id))}>
            <RefreshCcw /> Refresh metrics
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog('edit')}>
            <Pencil /> Edit
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void attempt('Could not change the database', dbApi.save({ ...instance, paused: !instance.paused }, '', false))}>
            {instance.paused ? <Play /> : <Pause />} {instance.paused ? 'Resume monitoring' : 'Pause monitoring'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog('remove')}>
            <Trash2 /> Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === 'edit' && <DatabaseDialog instance={instance} onClose={() => setDialog(null)} />}
      {dialog === 'remove' && (
        <ConfirmDialog
          title={`Remove ${instance.name}?`}
          action="Remove"
          destructive
          onClose={() => setDialog(null)}
          onConfirm={() => void attempt('Could not remove the database', dbApi.remove(instance.id), `${instance.name} removed`)}
        >
          Monitoring stops, and the saved password and history are deleted here. The database itself is not touched.
        </ConfirmDialog>
      )}
    </div>
  )
}
