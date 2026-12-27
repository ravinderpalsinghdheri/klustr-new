//go:build !windows

package servers

import (
	"io/fs"
	"strconv"
	"syscall"
)

func systemOwner(info fs.FileInfo) (uid, gid string) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", ""
	}
	return strconv.FormatUint(uint64(stat.Uid), 10), strconv.FormatUint(uint64(stat.Gid), 10)
}
