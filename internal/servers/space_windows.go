//go:build windows

package servers

import "golang.org/x/sys/windows"

func localSpace(dir string) int64 {
	name, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return unknownSpace
	}
	var free uint64
	if err := windows.GetDiskFreeSpaceEx(name, &free, nil, nil); err != nil {
		return unknownSpace
	}
	return spaceOf(free, 1)
}
