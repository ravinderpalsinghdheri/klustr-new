import { Folder, Star, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { placesOf, useFolderPlaces } from '@/store/folderPlaces'

// Favourite and recent folders of one computer.
export function PlacesMenu({ serverId, path, onGo }: { serverId: string; path: string; onGo: (path: string) => void }) {
  const { recent, favourites } = useFolderPlaces(placesOf(serverId))
  const { toggleFavourite, clearRecent } = useFolderPlaces.getState()
  const favourite = favourites.includes(path)
  const before = recent.filter((r) => r !== path)
  const row = (to: string, remove: boolean) => (
    <DropdownMenuItem key={to} title={to} onSelect={() => onGo(to)} className="text-xs">
      <Folder className="text-primary" />
      {/* The end of a path tells more than its start. */}
      <span className="min-w-0 flex-1 truncate text-left [direction:rtl]"><bdi>{to}</bdi></span>
      {remove && (
        <button
          type="button"
          aria-label={`Remove ${to} from favourites`}
          title="Remove from favourites"
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            toggleFavourite(serverId, to)
          }}
        >
          <X className="size-3" />
        </button>
      )}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label="Favourite and recent folders" title="Favourite and recent folders">
          <Star className={cn(favourite && 'fill-primary text-primary')} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-96 w-72">
        <DropdownMenuItem disabled={!path} onSelect={() => toggleFavourite(serverId, path)} className="text-xs">
          <Star className={cn(favourite && 'fill-primary text-primary')} />
          {favourite ? 'Remove this folder from favourites' : 'Add this folder to favourites'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Favourites</DropdownMenuLabel>
        {favourites.map((f) => row(f, true))}
        {favourites.length === 0 && <p className="px-1.5 pb-1 text-xs text-muted-foreground">None yet</p>}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Recent</DropdownMenuLabel>
        {before.map((r) => row(r, false))}
        {before.length === 0 && <p className="px-1.5 pb-1 text-xs text-muted-foreground">None yet</p>}
        {recent.length > 0 && <DropdownMenuItem onSelect={() => clearRecent(serverId)} className="text-xs text-muted-foreground">Clear recent folders</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
