package servers

import (
	"context"
	"slices"
)

// maxFolderNames is far more than anyone picks from; the rest can be typed.
const maxFolderNames = 20000

// FolderNames are the folders in Path, and links that lead to one.
type FolderNames struct {
	Path  string   `json:"path"`
	Names []string `json:"names"`
	// More is set when there are too many to list.
	More bool `json:"more"`
}

// ListFolders is ListFiles for a field that completes a path.
func (m *Manager) ListFolders(ctx context.Context, id, dir string) (FolderNames, error) {
	listing, err := m.ListFiles(ctx, id, dir)
	found := FolderNames{Path: listing.Path, Names: []string{}}
	if err != nil {
		return found, err
	}
	for _, e := range listing.Entries {
		if e.Type == FileTypeDir || e.ToDir {
			found.Names = append(found.Names, e.Name)
		}
	}
	slices.Sort(found.Names)
	if len(found.Names) > maxFolderNames {
		found.Names, found.More = found.Names[:maxFolderNames], true
	}
	return found, nil
}
