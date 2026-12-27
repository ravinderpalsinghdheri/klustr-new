//go:build !windows

package servers

import "golang.org/x/sys/unix"

func localSpace(dir string) int64 {
	var at unix.Statfs_t
	if err := unix.Statfs(dir, &at); err != nil || at.Blocks == 0 {
		return unknownSpace
	}
	return spaceOf(uint64(at.Bavail), uint64(at.Bsize)) //nolint:unconvert // The types differ between systems.
}
