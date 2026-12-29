package servers

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"errors"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

// Host keys are checked against the user's own ~/.ssh/known_hosts, which is
// only read, and a known_hosts file of Klustr's own, where newly trusted keys
// go.

func (m *Manager) ownKnownHosts() string { return filepath.Join(m.dir, "known_hosts") }

func (m *Manager) hostKeyCallbacks() []ssh.HostKeyCallback {
	paths := []string{m.ownKnownHosts()}
	if own := userKnownHosts(); own != "" {
		paths = append(paths, own)
	}
	var out []ssh.HostKeyCallback
	for _, path := range paths {
		// Loaded one by one: a line one file cannot parse must not hide the
		// keys in the other.
		if cb, err := knownhosts.New(path); err == nil {
			out = append(out, cb)
		}
	}
	return out
}

type hostKeyVerdict int

const (
	hostKeyUnknown hostKeyVerdict = iota
	hostKeyTrusted
	hostKeyChanged
)

func checkHostKey(callbacks []ssh.HostKeyCallback, addr string, remote net.Addr, key ssh.PublicKey) hostKeyVerdict {
	verdict := hostKeyUnknown
	for _, cb := range callbacks {
		err := cb(addr, remote, key)
		var keyErr *knownhosts.KeyError
		var revoked *knownhosts.RevokedError
		switch {
		case err == nil:
			if verdict != hostKeyChanged {
				verdict = hostKeyTrusted
			}
		case errors.As(err, &revoked):
			return hostKeyChanged
		case errors.As(err, &keyErr) && len(keyErr.Want) > 0 && verdict != hostKeyTrusted:
			verdict = hostKeyChanged
		}
	}
	return verdict
}

// hostKeyAlgorithms limits the handshake to the key types already on record
// for addr. Without it a server that also has a key of another type may offer
// that one, which would look like a changed key.
func hostKeyAlgorithms(callbacks []ssh.HostKeyCallback, addr string) []string {
	var algos []string
	for _, known := range knownKeys(callbacks, addr) {
		types := []string{known.Key.Type()}
		if types[0] == ssh.KeyAlgoRSA {
			types = []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256, ssh.KeyAlgoRSA}
		}
		for _, t := range types {
			if !slices.Contains(algos, t) {
				algos = append(algos, t)
			}
		}
	}
	return algos
}

// noKey is no server's key, so a known host answers with the keys it does have.
var noKey, _ = ssh.NewPublicKey(ed25519.PublicKey(make([]byte, ed25519.PublicKeySize)))

func knownKeys(callbacks []ssh.HostKeyCallback, addr string) []knownhosts.KnownKey {
	var out []knownhosts.KnownKey
	for _, cb := range callbacks {
		var keyErr *knownhosts.KeyError
		if errors.As(cb(addr, &net.TCPAddr{IP: net.IPv4zero, Port: 22}, noKey), &keyErr) {
			out = append(out, keyErr.Want...)
		}
	}
	return out
}

func (m *Manager) appendHostKey(addr string, key ssh.PublicKey) error {
	if m.base != nil {
		return m.base.appendHostKey(addr, key)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	current, err := os.ReadFile(m.ownKnownHosts())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if len(current) > 0 && !bytes.HasSuffix(current, []byte("\n")) {
		current = append(current, '\n')
	}
	line := knownhosts.Line([]string{knownhosts.Normalize(addr)}, key) + "\n"
	if err := writeFileAtomic(m.ownKnownHosts(), append(current, line...)); err != nil {
		return err
	}
	m.keyLog().hostAccepted(addr, ssh.FingerprintSHA256(key))
	return nil
}

// dropHostKeys removes the keys Klustr stored for addr and reports whether
// there were any.
func (m *Manager) dropHostKeys(addr string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	current, err := os.ReadFile(m.ownKnownHosts())
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	host := knownhosts.Normalize(addr)
	var kept bytes.Buffer
	dropped := false
	scanner := bufio.NewScanner(bytes.NewReader(current))
	for scanner.Scan() {
		line := scanner.Text()
		if first, _, _ := strings.Cut(line, " "); first == host {
			dropped = true
			continue
		}
		kept.WriteString(line + "\n")
	}
	if err := scanner.Err(); err != nil || !dropped {
		return false, err
	}
	return true, writeFileAtomic(m.ownKnownHosts(), kept.Bytes())
}
