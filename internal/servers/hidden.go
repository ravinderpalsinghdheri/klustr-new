package servers

import (
	"context"
	"io/fs"
	"path"
	"strings"
	"time"
)

// hiddenTimeout bounds the look into folders before they are copied.
const hiddenTimeout = 20 * time.Second

func isHidden(info fs.FileInfo) bool {
	return strings.HasPrefix(info.Name(), ".") || systemHidden(info)
}

type HiddenItems struct {
	Count int `json:"count"`
	// Items and Bytes are everything that would be copied.
	Items int   `json:"items"`
	Bytes int64 `json:"bytes"`
	// Complete is false when not everything could be looked at.
	Complete bool `json:"complete"`
}

// CountHidden sizes up a copy, and counts what a user who does not see hidden files would copy
// unseen with the folders among names: hidden items, and all inside hidden
// folders. A picked item itself is seen, whatever its name.
func (m *Manager) CountHidden(ctx context.Context, id, dir string, names []string) (HiddenItems, error) {
	for _, name := range names {
		if err := checkName(name); err != nil {
			return HiddenItems{}, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, hiddenTimeout)
	defer cancel()
	from, err := m.openSource(ctx, id, dir)
	if err != nil {
		return HiddenItems{}, fileProblem(err)
	}
	defer from.Close()
	// The library's calls take no context; closing its channel ends them.
	defer context.AfterFunc(ctx, func() { _ = from.Close() })()

	found := HiddenItems{Complete: true}
	var walk func(rel string, unseen bool)
	walk = func(rel string, unseen bool) {
		if ctx.Err() != nil {
			found.Complete = false
			return
		}
		children, err := from.ReadDir(rel)
		if err != nil {
			found.Complete = false
		}
		for _, child := range children {
			if checkName(child.Name()) != nil {
				continue
			}
			found.Items++
			if child.Mode().IsRegular() {
				found.Bytes += child.Size()
			}
			hidden := unseen || isHidden(child)
			if hidden {
				found.Count++
			}
			if child.IsDir() {
				walk(path.Join(rel, child.Name()), hidden)
			}
		}
	}
	for _, name := range names {
		info, err := from.Stat(name)
		if err != nil {
			found.Complete = false
			continue
		}
		found.Items++
		if info.IsDir() {
			walk(name, false)
		} else if info.Mode().IsRegular() {
			found.Bytes += info.Size()
		}
	}
	return found, nil
}
