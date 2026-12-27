package servers

import (
	"context"
	"fmt"
	"math"

	"github.com/pkg/sftp"
)

const unknownSpace = -1

// roomFinder is a target that can say how much still fits into its folder.
type roomFinder interface{ freeSpace() int64 }

func (p localTarget) freeSpace() int64 { return localSpace(p.root.Name()) }

func (p remotePlace) freeSpace() int64 {
	if _, ok := p.c.HasExtension("statvfs@openssh.com"); !ok {
		return unknownSpace
	}
	at, err := p.c.StatVFS(p.dir)
	// Some file systems, network ones above all, report no size at all, and a
	// read-only one has another problem than its room.
	const readOnly = 1
	if err != nil || at.Blocks == 0 || at.Flag&readOnly != 0 {
		return unknownSpace
	}
	return spaceOf(at.Bavail, at.Frsize)
}

func spaceOf(blocks, size uint64) int64 {
	if size != 0 && blocks > math.MaxInt64/size {
		return math.MaxInt64
	}
	return int64(blocks * size)
}

// FreeSpace tells how many bytes the user may still write in dir, -1 when that
// is not known.
func (m *Manager) FreeSpace(ctx context.Context, id, dir string) (int64, error) {
	if id == "" {
		return localSpace(dir), nil
	}
	if o, err := m.other(id); o != nil || err != nil {
		return unknownSpace, err
	}
	return withFiles(ctx, m, id, func(c *sftp.Client) (int64, error) { return remotePlace{c, dir}.freeSpace(), nil })
}

// checkRoom refuses a copy that cannot fit, before it fills the disk. Files
// that get replaced or skipped need less than their size, so then it only warns.
func (t *transfer) checkRoom(to target, r TransferRequest) error {
	place, ok := to.(roomFinder)
	if !ok {
		return nil
	}
	free := place.freeSpace()
	info := t.snapshot()
	needed := info.TotalBytes - info.DoneBytes
	short := ""
	if free != unknownSpace && needed > free {
		short = fmt.Sprintf("%s needs %s, but only %s is free in %s", info.ToName, sizeText(needed), sizeText(free), r.ToDir)
	}
	if short != "" && r.OnConflict == "" {
		return fmt.Errorf("not enough disk space: %s", short)
	}
	t.update(func(i *Transfer) { i.Note = short })
	return nil
}

func sizeText(n int64) string {
	size, unit := float64(n), 0
	units := []string{"B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"}
	for ; size >= 1024 && unit < len(units)-1; unit++ {
		size /= 1024
	}
	if unit == 0 {
		return fmt.Sprintf("%d B", n)
	}
	return fmt.Sprintf("%.1f %s", size, units[unit])
}
