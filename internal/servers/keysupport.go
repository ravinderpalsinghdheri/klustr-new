package servers

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
)

// KeySupport is what this computer offers for signing in with SSH.
type KeySupport struct {
	OS    string `json:"os"`
	Agent bool   `json:"agent"`
	// SecurityKeys counts the FIDO2 devices plugged in, -1 where that cannot be
	// told.
	SecurityKeys int `json:"securityKeys"`
}

func LocalKeySupport() KeySupport {
	out := KeySupport{OS: runtime.GOOS, SecurityKeys: -1}
	if sock, err := dialAgent(); err == nil {
		out.Agent = true
		_ = sock.Close()
	}
	if runtime.GOOS == "linux" {
		out.SecurityKeys = securityKeysIn("/sys/class/hidraw")
	}
	return out
}

// securityKeysIn counts the devices whose report descriptor starts with the
// FIDO usage page, 0xF1D0. It opens no device.
func securityKeysIn(dir string) int {
	paths, _ := filepath.Glob(filepath.Join(dir, "*", "device", "report_descriptor"))
	n := 0
	for _, path := range paths {
		if raw, err := os.ReadFile(path); err == nil && bytes.HasPrefix(raw, []byte{0x06, 0xd0, 0xf1}) {
			n++
		}
	}
	return n
}
