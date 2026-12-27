//go:build windows

package servers

import (
	"io/fs"
	"syscall"
)

// systemHidden reads the attribute of a file on this computer. SFTP and FTP do
// not carry it, so on a Windows server only the name counts.
func systemHidden(info fs.FileInfo) bool {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return ok && data.FileAttributes&syscall.FILE_ATTRIBUTE_HIDDEN != 0
}
