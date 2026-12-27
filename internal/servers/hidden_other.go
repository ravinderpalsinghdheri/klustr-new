//go:build !windows

package servers

import "io/fs"

func systemHidden(fs.FileInfo) bool { return false }
