package servers

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"klustr/internal/audit"
)

// errReadOnly mirrors the guard internal/kube applies to a context: an
// accident guard, not a security boundary.
var errReadOnly = errors.New("read-only mode is on")

// Manager owns the saved servers and their SSH connections.
type Manager struct {
	dir string
	// base is set on a Sibling, and siblings are those of this one.
	base     *Manager
	siblings []*Manager

	mu       sync.Mutex
	data     fileData
	loadErr  error
	conns    map[string]*conn
	secrets  map[string]string
	readOnly bool
	tasks    []*task
	onTask   func(Task)
	onConn   func(serverID string)
	// audit records the connections; nil records nothing.
	audit *audit.Recorder

	links  map[string]*fileLink
	onLink func(FileLink)
	// linkRevision orders the states of all links, as they travel to the
	// frontend on two ways.
	linkRevision atomic.Int64
	// linkRetry is the wait before the second attempt; it doubles after that.
	linkRetry time.Duration
	history   *linkHistory

	transfers     []*transfer
	onTransfer    func(Transfer)
	transferSlots *gate
	// sums is set where copies are compared by checksum too.
	sums *summer

	// edits are the server files open in other applications, and editsDir is where
	// their copies are.
	edits        []*edit
	editsDir     string
	editEvery    time.Duration
	editRevision atomic.Int64
	onEdit       func(Edit)
	adopting     *time.Timer
	opening      sync.Mutex

	keepAlive time.Duration

	// checks limits how many servers are read at a time.
	checks *gate
	// metrics is the history of the readings; nil keeps none.
	metrics *metricsHistory

	terminals *terminalManager
}

func NewManager() *Manager {
	m := newManagerAt(defaultDir())
	if m.dir != "" {
		m.metrics = newMetricsHistory(filepath.Join(m.dir, "servers-history.db"))
	}
	if cache, err := os.UserCacheDir(); err == nil {
		m.editsDir = filepath.Join(cache, "klustr", "edits")
	}
	return m
}

func newManagerAt(dir string) *Manager {
	m := &Manager{
		dir:       dir,
		conns:     map[string]*conn{},
		links:     map[string]*fileLink{},
		secrets:   map[string]string{},
		terminals: newTerminalManager(),
		keepAlive: keepAlive,
		linkRetry: time.Second,
		editsDir:  filepath.Join(dir, "edits"),
		editEvery: time.Second,
		history:   &linkHistory{path: historyPath(dir)},

		transferSlots: newGate(maxRunningTransfers),
		checks:        newGate(maxChecks),
	}
	if dir == "" {
		m.loadErr = errors.New("no configuration directory for this user")
		return m
	}
	m.data, m.loadErr = loadFile(m.path())
	if m.loadErr == nil && m.data.RemovedKeys == nil {
		m.data.RemovedKeys = m.removedBefore()
	}
	return m
}

func (m *Manager) path() string { return filepath.Join(m.dir, "servers.json") }

// saveLocked writes next and adopts it. A list that failed to load is never
// overwritten, so a damaged file can still be repaired by hand.
func (m *Manager) saveLocked(next fileData) error {
	if m.loadErr != nil {
		return m.loadErr
	}
	raw, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(m.path(), raw); err != nil {
		return fmt.Errorf("saving the server list: %w", err)
	}
	m.data = next
	return nil
}

func (m *Manager) List() ([]Server, error) {
	if m.base != nil {
		return m.base.List()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Server{}, m.data.Servers...), m.loadErr
}

func (m *Manager) server(id string) (Server, error) {
	if m.base != nil {
		return m.base.server(id)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.data.Servers {
		if s.ID == id {
			return s, nil
		}
	}
	return Server{}, errors.New("this server is no longer in the list")
}

// clash reports why s cannot be saved next to the other servers. Names are
// unique because destructive actions are confirmed by typing one.
func clash(list []Server, s Server) error {
	for _, other := range list {
		if other.ID == s.ID {
			continue
		}
		if strings.EqualFold(other.Name, s.Name) {
			return fmt.Errorf("a server named %q already exists", other.Name)
		}
		if strings.EqualFold(other.Host, s.Host) && other.Port == s.Port && other.User == s.User {
			return fmt.Errorf("%s@%s:%d is already saved as %q", s.User, s.Host, s.Port, other.Name)
		}
	}
	return nil
}

// Add saves a new server. secret, when set, is its password or key passphrase;
// it is kept in memory only.
func (m *Manager) Add(s Server, secret string) (Server, error) {
	s, err := m.add(s, secret)
	if err == nil {
		m.noteAssignment(Server{}, s)
	}
	return s, err
}

func (m *Manager) add(s Server, secret string) (Server, error) {
	s, err := normalizeServer(s)
	if err != nil {
		return s, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.ID = newID()
	if err := clash(m.data.Servers, s); err != nil {
		return s, err
	}
	next := m.data
	next.Servers = append(slices.Clone(m.data.Servers), s)
	if err := m.saveLocked(next); err != nil {
		return s, err
	}
	if secret != "" {
		m.secrets[s.ID] = secret
	}
	return s, nil
}

func (m *Manager) Update(s Server) (Server, error) {
	s, err := normalizeServer(s)
	if err != nil {
		return s, err
	}
	m.mu.Lock()
	i := slices.IndexFunc(m.data.Servers, func(o Server) bool { return o.ID == s.ID })
	if i < 0 {
		m.mu.Unlock()
		return s, errors.New("this server is no longer in the list")
	}
	if err := clash(m.data.Servers, s); err != nil {
		m.mu.Unlock()
		return s, err
	}
	old := m.data.Servers[i]
	next := m.data
	next.Servers = slices.Clone(m.data.Servers)
	next.Servers[i] = s
	if old.Host != s.Host || old.Port != s.Port {
		next.LastConnected = maps.Clone(next.LastConnected)
		delete(next.LastConnected, s.ID)
	}
	if err := m.saveLocked(next); err != nil {
		m.mu.Unlock()
		return s, err
	}
	var stale *conn
	moved := old.Host != s.Host || old.Port != s.Port || old.User != s.User
	otherKey := old.Auth != s.Auth || old.KeyPath != s.KeyPath || old.CertPath != s.CertPath
	if moved || otherKey {
		// A secret belongs to the account it was typed for.
		delete(m.secrets, s.ID)
	}
	if moved {
		stale = m.conns[s.ID]
		delete(m.conns, s.ID)
	}
	m.mu.Unlock()
	if otherKey {
		m.noteAssignment(old, s)
		if !moved {
			// It is the same account on the same server, so what is open stays
			// open and the next sign-in uses the new way.
			m.conn(s.ID).retry()
		}
	}
	if stale != nil {
		m.dropAllLinks(s.ID)
		m.terminals.stopServer(s.ID)
		stale.closeFor("The server's connection settings were changed")
	}
	return s, nil
}

// Remove forgets a server. The machine itself is not touched.
func (m *Manager) Remove(id string) error {
	gone, _ := m.server(id)
	m.mu.Lock()
	next := m.data
	next.Servers = nil
	for _, s := range m.data.Servers {
		if s.ID != id {
			next.Servers = append(next.Servers, s)
		}
	}
	next.Groups = nil
	for _, g := range m.data.Groups {
		g = g.clone()
		g.ServerIDs = slices.DeleteFunc(g.ServerIDs, func(member string) bool { return member == id })
		next.Groups = append(next.Groups, g)
	}
	next.LastConnected = maps.Clone(next.LastConnected)
	delete(next.LastConnected, id)
	if err := m.saveLocked(next); err != nil {
		m.mu.Unlock()
		return err
	}
	c := m.conns[id]
	delete(m.conns, id)
	delete(m.secrets, id)
	m.mu.Unlock()
	m.noteAssignment(gone, Server{ID: gone.ID, Name: gone.Name})
	m.dropAllLinks(id)
	m.history.forget(id)
	if m.metrics != nil {
		m.metrics.forget(id)
	}
	m.terminals.stopServer(id)
	if c != nil {
		c.closeFor("The server was removed from Nemesis")
	}
	return nil
}

func (m *Manager) Runbooks() []Runbook {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Runbook{}, m.data.Runbooks...)
}

// SaveRunbook adds r, or replaces the runbook with its ID.
func (m *Manager) SaveRunbook(r Runbook) (Runbook, error) {
	r, err := normalizeRunbook(r)
	if err != nil {
		return r, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.data
	next.Runbooks = slices.Clone(m.data.Runbooks)
	if i := slices.IndexFunc(next.Runbooks, func(o Runbook) bool { return o.ID == r.ID }); r.ID != "" && i >= 0 {
		next.Runbooks[i] = r
	} else {
		r.ID = newID()
		next.Runbooks = append(next.Runbooks, r)
	}
	return r, m.saveLocked(next)
}

func (m *Manager) RemoveRunbook(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.data
	next.Runbooks = nil
	for _, r := range m.data.Runbooks {
		if r.ID != id {
			next.Runbooks = append(next.Runbooks, r)
		}
	}
	return m.saveLocked(next)
}

// SetReadOnly makes every call that changes a server refuse.
func (m *Manager) SetReadOnly(on bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.readOnly = on
}

func (m *Manager) assertWritable() error {
	if m.base != nil {
		return m.base.assertWritable()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.readOnly {
		return errReadOnly
	}
	return nil
}

// SetSecret stores the password or key passphrase for a server, in memory,
// and lets the next check sign in with it.
func (m *Manager) SetSecret(id, secret string) error {
	if _, err := m.server(id); err != nil {
		return err
	}
	m.mu.Lock()
	if secret == "" {
		delete(m.secrets, id)
	} else {
		m.secrets[id] = secret
	}
	m.mu.Unlock()
	m.conn(id).unblock()
	return nil
}

func (m *Manager) secret(id string) string {
	if m.base != nil {
		return m.base.secret(id)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.secrets[id]
}

func (m *Manager) conn(id string) *conn {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := m.conns[id]
	if c == nil {
		c = &conn{}
		m.conns[id] = c
	}
	return c
}

// Shutdown closes every shell and connection.
func (m *Manager) Shutdown() {
	m.leave()
	m.terminals.stopAll()
	m.stopEdits()
	m.stopTransfers()
	m.dropLinks("")
	m.mu.Lock()
	conns := m.conns
	m.conns = map[string]*conn{}
	clear(m.secrets)
	tasks := slices.Clone(m.tasks)
	m.mu.Unlock()
	for _, t := range tasks {
		t.cancel()
	}
	for _, c := range conns {
		c.closeFor("Nemesis was closed")
	}
	if m.metrics != nil {
		m.metrics.close()
	}
}

// SetConnectionCallback registers cb to hear that a server was signed in to,
// logged out of or lost. cb must not block.
func (m *Manager) SetConnectionCallback(cb func(serverID string)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onConn = cb
}

// noteConnected remembers when id was signed in to. Failing to save that is no
// reason to refuse the connection.
func (m *Manager) noteConnected(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !slices.ContainsFunc(m.data.Servers, func(s Server) bool { return s.ID == id }) {
		return
	}
	next := m.data
	next.LastConnected = maps.Clone(next.LastConnected)
	if next.LastConnected == nil {
		next.LastConnected = map[string]string{}
	}
	next.LastConnected[id] = now()
	_ = m.saveLocked(next)
}

func (m *Manager) lastConnected(id string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.data.LastConnected[id]
}

func (m *Manager) connectionChanged(id string) {
	m.mu.Lock()
	cb := m.onConn
	m.mu.Unlock()
	if cb != nil {
		cb(id)
	}
}

// writable resolves the server for a call that changes it.
func (m *Manager) writable(id string) (Server, error) {
	if err := m.assertWritable(); err != nil {
		return Server{}, err
	}
	return m.server(id)
}
