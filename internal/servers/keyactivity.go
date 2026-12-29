package servers

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"klustr/internal/audit"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	ActivityCreated    = "created"
	ActivityImported   = "imported"
	ActivityRenamed    = "renamed"
	ActivityAssigned   = "assigned"
	ActivityUnassigned = "unassigned"
	ActivityUsed       = "used"
	ActivityFailed     = "failed"
	ActivityRemoved    = "removed"

	maxKeyActivity = 1000
)

// KeyActivity is one thing that happened to a credential. It never holds a
// private key or a passphrase.
type KeyActivity struct {
	At     string `json:"at"`
	Action string `json:"action"`
	// KeyID is the ID of the LocalKey, "" for a file that was not in the list.
	KeyID  string `json:"keyId"`
	Name   string `json:"name"`
	User   string `json:"user"`
	Server string `json:"server"`
	Detail string `json:"detail"`

	ServerID string `json:"serverId"`
}

// seenHost is what is known about a host key beyond the key itself, which is
// in known_hosts.
type seenHost struct {
	Fingerprint string `json:"fingerprint"`
	// FirstSeen is when the user accepted it; "" for a key from before this was
	// written down.
	FirstSeen    string `json:"firstSeen,omitempty"`
	LastVerified string `json:"lastVerified,omitempty"`
	// Changed is another key the server showed since.
	Changed   *HostKey `json:"changed,omitempty"`
	ChangedAt string   `json:"changedAt,omitempty"`
}

type keyLogData struct {
	Events []KeyActivity        `json:"events"`
	Hosts  map[string]*seenHost `json:"hosts"`
}

// keyLog is a file of its own beside the server list: losing it must never
// cost a server or a key.
type keyLog struct {
	path string

	mu     sync.Mutex
	loaded bool
	data   keyLogData
}

var (
	keyLogsMu sync.Mutex
	keyLogs   = map[string]*keyLog{}
)

// keyLog is one for every Manager of a directory. A Dedicated Shell signs in
// with a Manager of its own, and two copies would overwrite each other.
func (m *Manager) keyLog() *keyLog {
	keyLogsMu.Lock()
	defer keyLogsMu.Unlock()
	l := keyLogs[m.dir]
	if l == nil {
		l = &keyLog{}
		if m.dir != "" {
			l.path = filepath.Join(m.dir, "key-activity.json")
		}
		keyLogs[m.dir] = l
	}
	return l
}

func (l *keyLog) loadLocked() {
	if !l.loaded {
		l.loaded = true
		if raw, err := os.ReadFile(l.path); err == nil && json.Unmarshal(raw, &l.data) != nil {
			l.data = keyLogData{}
		}
	}
	if l.data.Hosts == nil {
		l.data.Hosts = map[string]*seenHost{}
	}
}

// saveLocked may fail; what was noted then lasts until the app is closed.
func (l *keyLog) saveLocked() {
	if l.path == "" {
		return
	}
	if raw, err := json.Marshal(l.data); err == nil {
		_ = writeFileAtomic(l.path, raw)
	}
}

func (l *keyLog) add(e KeyActivity) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.loadLocked()
	e.At, e.User = now(), audit.CurrentUser()
	// Monitoring signs in again after every break, so one a day is enough.
	if e.Action == ActivityUsed && slices.ContainsFunc(l.data.Events, func(o KeyActivity) bool {
		return o.Action == e.Action && o.KeyID == e.KeyID && o.ServerID == e.ServerID && sameDay(o.At, e.At)
	}) {
		return
	}
	l.data.Events = append(l.data.Events, e)
	l.data.Events = slices.Clone(l.data.Events[max(0, len(l.data.Events)-maxKeyActivity):])
	l.saveLocked()
}

func sameDay(a, b string) bool {
	x, err := time.Parse(time.RFC3339, a)
	y, err2 := time.Parse(time.RFC3339, b)
	return err == nil && err2 == nil && x.Local().Format(time.DateOnly) == y.Local().Format(time.DateOnly)
}

// host changes what is known about addr with change.
func (l *keyLog) host(addr string, change func(h *seenHost)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.loadLocked()
	addr = knownhosts.Normalize(addr)
	if l.data.Hosts[addr] == nil {
		l.data.Hosts[addr] = &seenHost{}
	}
	change(l.data.Hosts[addr])
	l.saveLocked()
}

func (l *keyLog) hostAccepted(addr, fingerprint string) {
	l.host(addr, func(h *seenHost) { *h = seenHost{Fingerprint: fingerprint, FirstSeen: now()} })
}

func (l *keyLog) hostVerified(addr, fingerprint string) {
	l.host(addr, func(h *seenHost) {
		if h.Fingerprint != fingerprint {
			*h = seenHost{Fingerprint: fingerprint}
		}
		h.LastVerified, h.Changed, h.ChangedAt = now(), nil, ""
	})
}

func (l *keyLog) hostChanged(addr string, offered HostKey) {
	l.host(addr, func(h *seenHost) { h.Changed, h.ChangedAt = &offered, now() })
}

func (l *keyLog) forgetHost(addr string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.loadLocked()
	delete(l.data.Hosts, knownhosts.Normalize(addr))
	l.saveLocked()
}

func (l *keyLog) seen(addr string) seenHost {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.loadLocked()
	if h := l.data.Hosts[knownhosts.Normalize(addr)]; h != nil {
		return *h
	}
	return seenHost{}
}

// KeyActivity lists what happened to the credentials, newest first.
func (m *Manager) KeyActivity() []KeyActivity {
	l := m.keyLog()
	l.mu.Lock()
	l.loadLocked()
	out := append([]KeyActivity{}, l.data.Events...)
	l.mu.Unlock()
	m.mu.Lock()
	names := map[string]string{}
	for _, k := range m.data.Keys {
		names[k.id()] = k.Name
	}
	m.mu.Unlock()
	for i := range out {
		// A sign-in does not know what the user calls the key.
		if name := names[out[i].KeyID]; name != "" && out[i].Action != ActivityRenamed && out[i].Action != ActivityRemoved {
			out[i].Name = name
		}
	}
	slices.Reverse(out)
	return out
}

// noteSignIn records what became of a sign-in with a key file. public is nil
// when the file could not be used.
func (m *Manager) noteSignIn(s Server, public ssh.PublicKey, err error) {
	if s.Auth != AuthKey {
		return
	}
	e := KeyActivity{Action: ActivityUsed, Name: filepath.Base(s.credentialPath()), Server: s.Name, ServerID: s.ID}
	if s.CertPath != "" {
		e.KeyID = certID(s.CertPath)
	} else if public != nil {
		e.KeyID = ssh.FingerprintSHA256(public)
	}
	if err != nil {
		e.Action, e.Detail = ActivityFailed, err.Error()
	}
	m.keyLog().add(e)
}

// noteAssignment records that s signs in with something else than old did.
func (m *Manager) noteAssignment(old, s Server) {
	if old.Auth == s.Auth && old.KeyPath == s.KeyPath && old.CertPath == s.CertPath {
		return
	}
	for _, x := range []struct {
		s      Server
		action string
	}{{old, ActivityUnassigned}, {s, ActivityAssigned}} {
		if x.s.Auth != AuthKey || x.s.NeedsSignIn() {
			continue
		}
		e := KeyActivity{Action: x.action, Name: filepath.Base(x.s.credentialPath()), Server: s.Name, ServerID: s.ID}
		if k, ok := m.savedFor(x.s); ok {
			e.KeyID, e.Name = k.id(), k.Name
		} else if x.s.CertPath != "" {
			e.KeyID = certID(x.s.CertPath)
		}
		m.keyLog().add(e)
	}
}
