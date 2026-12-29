package servers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	HostKeyVerified = "verified"
	// HostKeyOnRecord is a stored key the server has not shown yet since that
	// is written down.
	HostKeyOnRecord = "on-record"
	HostKeyMissing  = "none"
	HostKeyOther    = "changed"
)

// HostKeyInfo is what is known about the key a server proves itself with. It
// is not a key anyone signs in with.
type HostKeyInfo struct {
	ServerID string `json:"serverId"`
	Host     string `json:"host"`
	// Status is one of the HostKey constants.
	Status string `json:"status"`
	// Keys are the ones on record; a server may have one of each type.
	Keys []HostKey `json:"keys"`
	// Own is set when Nemesis stored the key and so can forget it.
	Own          bool   `json:"own"`
	FirstSeen    string `json:"firstSeen"`
	LastVerified string `json:"lastVerified"`
	// Offered is the key the server showed instead of, or without, one on
	// record.
	Offered HostKey `json:"offered"`
}

// HostKeys tells for every server which host key is on record.
func (m *Manager) HostKeys() []HostKeyInfo {
	list, _ := m.List()
	callbacks := m.hostKeyCallbacks()
	out := []HostKeyInfo{}
	for _, s := range list {
		out = append(out, m.hostKeyInfo(s, callbacks))
	}
	return out
}

func (m *Manager) hostKeyInfo(s Server, callbacks []ssh.HostKeyCallback) HostKeyInfo {
	info := HostKeyInfo{ServerID: s.ID, Host: address(s), Status: HostKeyMissing, Keys: []HostKey{}}
	for _, k := range knownKeys(callbacks, address(s)) {
		key := HostKey{Type: k.Key.Type(), Fingerprint: ssh.FingerprintSHA256(k.Key)}
		info.Keys = append(info.Keys, key)
		info.Own = info.Own || k.Filename == m.ownKnownHosts()
	}
	if len(info.Keys) == 0 {
		return info
	}
	info.Status = HostKeyOnRecord
	seen := m.keyLog().seen(address(s))
	for _, k := range info.Keys {
		if k.Fingerprint != seen.Fingerprint {
			continue
		}
		info.FirstSeen, info.LastVerified = seen.FirstSeen, seen.LastVerified
		if seen.LastVerified != "" {
			info.Status = HostKeyVerified
		}
	}
	if seen.Changed != nil {
		info.Status, info.Offered = HostKeyOther, *seen.Changed
	}
	return info
}

// noteHostKey records what the server at addr just showed.
func (m *Manager) noteHostKey(addr string, offered HostKey, verdict hostKeyVerdict) {
	switch verdict {
	case hostKeyTrusted:
		m.keyLog().hostVerified(addr, offered.Fingerprint)
	case hostKeyChanged:
		m.keyLog().hostChanged(addr, offered)
	}
}

var errHostKeySeen = errors.New("host key seen")

// VerifyHostKey asks the server for its host key and compares it with the one
// on record. It does not sign in, and it trusts nothing: an unknown key can be
// accepted with TrustHostKey after it.
func (m *Manager) VerifyHostKey(ctx context.Context, id string) (HostKeyInfo, error) {
	s, err := m.server(id)
	if err != nil {
		return HostKeyInfo{}, err
	}
	addr, callbacks := address(s), m.hostKeyCallbacks()
	dialer := net.Dialer{Timeout: dialTimeout}
	raw, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return HostKeyInfo{}, fmt.Errorf("no connection to %s: %w", addr, err)
	}
	defer raw.Close()
	_ = raw.SetDeadline(time.Now().Add(handshakeTimeout))
	var shown ssh.PublicKey
	verdict := hostKeyUnknown
	_, _, _, err = ssh.NewClientConn(raw, addr, &ssh.ClientConfig{
		User: s.User, HostKeyAlgorithms: hostKeyAlgorithms(callbacks, addr),
		HostKeyCallback: func(_ string, remote net.Addr, key ssh.PublicKey) error {
			shown, verdict = key, checkHostKey(callbacks, addr, remote, key)
			return errHostKeySeen
		},
	})
	if shown == nil {
		return HostKeyInfo{}, fmt.Errorf("the server did not show its host key: %w", err)
	}
	offered := HostKey{Type: shown.Type(), Fingerprint: ssh.FingerprintSHA256(shown)}
	m.noteHostKey(addr, offered, verdict)
	info := m.hostKeyInfo(s, callbacks)
	if verdict == hostKeyUnknown {
		info.Offered = offered
		c := m.conn(id)
		c.mu.Lock()
		c.pendingKey = shown
		c.mu.Unlock()
	}
	return info, nil
}

// userKnownHosts is the user's own file, which is only read.
func userKnownHosts() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".ssh", "known_hosts")
}
