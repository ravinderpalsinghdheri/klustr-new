package servers

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	EventConnected       = "connected"
	EventReconnected     = "reconnected"
	EventDisconnected    = "disconnected"
	EventLost            = "lost"
	EventConnectFailed   = "connect-failed"
	EventReconnectFailed = "reconnect-failed"

	maxLinkEvents = 100
)

// LinkEvent is one entry in the history of a server's file connections. It
// never holds a secret.
type LinkEvent struct {
	At       string `json:"at"`
	Event    string `json:"event"`
	Protocol string `json:"protocol"`
	Account  string `json:"account"`
	Category string `json:"category"`
	Detail   string `json:"detail"`
	// Seconds is how long a connection that ended had lasted.
	Seconds int64 `json:"seconds"`
}

// linkHistory is saved beside the server list, in a file of its own: losing it
// must never cost a server.
type linkHistory struct {
	path string

	mu     sync.Mutex
	loaded bool
	events map[string][]LinkEvent
}

func (h *linkHistory) loadLocked() {
	if h.loaded {
		return
	}
	h.loaded = true
	if raw, err := os.ReadFile(h.path); err == nil {
		_ = json.Unmarshal(raw, &h.events)
	}
	if h.events == nil {
		h.events = map[string][]LinkEvent{}
	}
}

// saveLocked may fail; the history then lasts until the app is closed.
func (h *linkHistory) saveLocked() {
	if h.path == "" {
		return
	}
	if raw, err := json.Marshal(h.events); err == nil {
		_ = writeFileAtomic(h.path, raw)
	}
}

func (h *linkHistory) add(serverID string, e LinkEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.loadLocked()
	all := append(h.events[serverID], e)
	// The reason for a lost connection may be known only after the next one.
	slices.SortStableFunc(all, func(a, b LinkEvent) int { return strings.Compare(a.At, b.At) })
	h.events[serverID] = slices.Clone(all[max(0, len(all)-maxLinkEvents):])
	h.saveLocked()
}

func (h *linkHistory) list(serverID string) []LinkEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.loadLocked()
	out := append([]LinkEvent{}, h.events[serverID]...)
	slices.Reverse(out)
	return out
}

func (h *linkHistory) forget(serverID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.loadLocked()
	if _, ok := h.events[serverID]; ok {
		delete(h.events, serverID)
		h.saveLocked()
	}
}

// lastConnected is when the files were last reached with protocol, or "".
func (h *linkHistory) lastConnected(serverID, protocol string) string {
	for _, e := range h.list(serverID) {
		if e.Protocol == protocol && (e.Event == EventConnected || e.Event == EventReconnected) {
			return e.At
		}
	}
	return ""
}

// FileLinkHistory lists what happened to the file connections of a server,
// newest first.
func (m *Manager) FileLinkHistory(serverID string) []LinkEvent { return m.history.list(serverID) }

func (m *Manager) note(info FileLink, event, category, detail string, at, since time.Time) {
	e := LinkEvent{At: stamp(at), Event: event, Protocol: info.Protocol, Account: info.account(), Category: category, Detail: detail}
	if !since.IsZero() {
		e.Seconds = int64(at.Sub(since).Seconds())
	}
	m.history.add(info.ServerID, e)
}

func historyPath(dir string) string {
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "file-connections.json")
}
