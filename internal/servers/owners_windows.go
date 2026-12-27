//go:build windows

package servers

import "io/fs"

// Files on Windows have no UID and GID.
func systemOwner(fs.FileInfo) (uid, gid string) { return "", "" }
