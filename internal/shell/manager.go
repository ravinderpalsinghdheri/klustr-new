package shell

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"klustr/internal/audit"
	"klustr/internal/servers"
)

const (
	checkInterval = 60 * time.Second
	checkTimeout  = 15 * time.Second
	openTimeout   = 20 * time.Second
	closeTimeout  = 5 * time.Second
	// stableAfter is how long a connection has to last before losing it counts
	// as a new problem, not as the last one going on.
	stableAfter = 60 * time.Second
)

var retryDelays = []time.Duration{
	2 * time.Second, 5 * time.Second, 10 * time.Second,
	20 * time.Second, 30 * time.Second, 60 * time.Second,
}

type State string

const (
	Connecting   State = "connecting"
	Connected    State = "connected"
	Checking     State = "checking"
	Lost         State = "lost"
	Reconnecting State = "reconnecting"
	Disconnected State = "disconnected"
	Failed       State = "failed"
)

// Info is what a window shows of a session. It holds no secret.
type Info struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Host  string `json:"host"`
	Port  int    `json:"port"`
	User  string `json:"user"`
	Auth  string `json:"auth"`
	State State  `json:"state"`
	// Problem says why the session is lost or failed.
	Problem string `json:"problem"`
	// Needs is "password" or "passphrase" when signing in takes one.
	Needs string `json:"needs"`
	// HostKey is set while the server's key waits for the user to confirm it.
	HostKey servers.HostKey `json:"hostKey"`
	// WasConnected tells a first connection that failed from a reconnection.
	WasConnected  bool   `json:"wasConnected"`
	LastCheckAt   string `json:"lastCheckAt"`
	LatencyMillis int64  `json:"latencyMillis"`
	AutoReconnect bool   `json:"autoReconnect"`
	// Attempt counts the automatic reconnections, from 1 to MaxAttempts.
	Attempt       int    `json:"attempt"`
	MaxAttempts   int    `json:"maxAttempts"`
	NextAttemptAt string `json:"nextAttemptAt"`
}

// Active reports whether the session has a connection or is working on one.
func (i Info) Active() bool {
	switch i.State {
	case Connecting, Connected, Checking, Reconnecting:
		return true
	default:
		return false
	}
}

// Events is how a Manager reaches the window that owns a session.
type Events struct {
	State  func(owner uint, info Info)
	Output func(owner uint, id string) io.WriteCloser
}

// Manager owns the sessions of all windows. A session answers only to the
// window that opened it.
type Manager struct {
	events Events
	dial   func(ctx context.Context, s servers.Server, secret string) (*servers.Link, error)

	interval time.Duration
	timeout  time.Duration
	delays   []time.Duration

	mu       sync.Mutex
	sessions map[string]*session
	counter  int

	// recorder and describe record the connections; without a recorder
	// nothing is.
	recorder *audit.Recorder
	describe func(s servers.Server, by string, at time.Time) audit.Start

	login func(serverID string) (servers.Server, string, error)
}

// SetLogin tells where to ask how a saved server is signed in to by now. It is
// asked only after the key a session was opened with was removed.
func (m *Manager) SetLogin(login func(serverID string) (servers.Server, string, error)) {
	m.login = login
}

// KeyRemoved makes the sessions that signed in with the key forget it. They stay
// connected; only a new sign-in needs another way.
func (m *Manager) KeyRemoved(key servers.RemovedKey) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if key.Matches(s.server) {
			s.mu.Lock()
			s.keyRemoved, s.secret = true, ""
			s.mu.Unlock()
		}
	}
}

// SetRecorder makes the manager record its connections in r. describe fills in
// what the history shows about a server, such as its environment.
func (m *Manager) SetRecorder(r *audit.Recorder, describe func(s servers.Server, by string, at time.Time) audit.Start) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.recorder, m.describe = r, describe
}

// begin starts the record of a connection to s. Every Dedicated Shell
// connection is one the user asked for.
func (m *Manager) begin(s servers.Server, at time.Time) *audit.Session {
	m.mu.Lock()
	r, describe := m.recorder, m.describe
	m.mu.Unlock()
	if r == nil {
		return nil
	}
	start := audit.Start{ServerID: s.ID, ServerName: s.Name, Host: s.Host, Port: s.Port, RemoteUser: s.User, InitiatedBy: audit.ByUser, At: at}
	if describe != nil {
		start = describe(s, audit.ByUser, at)
	}
	start.Type = audit.TypeDedicated
	return r.Begin(start)
}

func NewManager(events Events) *Manager {
	return &Manager{
		events: events, dial: servers.Dial,
		interval: checkInterval, timeout: checkTimeout, delays: retryDelays,
		sessions: map[string]*session{},
	}
}

// Open adds a session to a window. It does not connect yet, so that the window
// can listen first.
func (m *Manager) Open(owner uint, server servers.Server, secret string, autoReconnect bool) (Info, error) {
	server, err := servers.Normalize(server)
	if err != nil {
		return Info{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.counter++
	s := &session{m: m, owner: owner, server: server, secret: secret, cols: 80, rows: 24}
	s.info = Info{
		ID: fmt.Sprintf("dedicated-%d", m.counter), Name: server.Name, Host: server.Host, Port: server.Port,
		User: server.User, Auth: server.Auth, State: Disconnected,
		AutoReconnect: autoReconnect, MaxAttempts: len(m.delays), LatencyMillis: -1,
	}
	m.sessions[s.info.ID] = s
	return s.info, nil
}

func (m *Manager) session(owner uint, id string) (*session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil && s.owner == owner {
		return s, nil
	}
	return nil, errors.New("this session is closed")
}

// Connect connects a session, or replaces its connection with a new one.
func (m *Manager) Connect(ctx context.Context, owner uint, id string) error {
	s, err := m.session(owner, id)
	if err != nil {
		return err
	}
	return s.connect(ctx)
}

// Disconnect ends the connection, or the attempts to make one, and keeps the
// session.
func (m *Manager) Disconnect(owner uint, id string) error {
	s, err := m.session(owner, id)
	if err != nil {
		return err
	}
	s.stop()
	return nil
}

// Close ends a session for good.
func (m *Manager) Close(owner uint, id string) {
	s, err := m.session(owner, id)
	if err != nil {
		return
	}
	m.mu.Lock()
	delete(m.sessions, id)
	m.mu.Unlock()
	s.close()
}

func (m *Manager) CloseAll(owner uint) {
	for _, s := range m.owned(owner) {
		m.Close(owner, s.info.ID)
	}
}

func (m *Manager) owned(owner uint) []*session {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []*session
	for _, s := range m.sessions {
		if s.owner == owner {
			out = append(out, s)
		}
	}
	return out
}

// ActiveCount is how many sessions closing the window would cut off.
func (m *Manager) ActiveCount(owner uint) int {
	n := 0
	for _, s := range m.owned(owner) {
		if s.snapshot().Active() {
			n++
		}
	}
	return n
}

// Shutdown ends every session of every window.
func (m *Manager) Shutdown() {
	m.mu.Lock()
	sessions := m.sessions
	m.sessions = map[string]*session{}
	m.mu.Unlock()
	for _, s := range sessions {
		s.closeFor("Nemesis was closed")
	}
}

func (m *Manager) Input(owner uint, id, data string) {
	if s, err := m.session(owner, id); err == nil {
		s.send(data)
	}
}

func (m *Manager) Resize(owner uint, id string, cols, rows uint16) {
	if s, err := m.session(owner, id); err == nil && cols > 0 && rows > 0 {
		s.resize(cols, rows)
	}
}

// SetSecret gives a session the password or passphrase it asked for. It stays
// in memory, for this session alone.
func (m *Manager) SetSecret(owner uint, id, secret string) error {
	s, err := m.session(owner, id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.secret = secret
	return nil
}

// TrustHostKey records the key the user confirmed. The fingerprint is the one
// they saw, so a key that changed in between is not trusted by accident.
func (m *Manager) TrustHostKey(owner uint, id, fingerprint string) error {
	s, err := m.session(owner, id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	refused := s.refused
	s.mu.Unlock()
	if refused == nil || refused.State != servers.StateHostKey || refused.HostKey.Fingerprint != fingerprint {
		return errors.New("the server presented another key; connect again")
	}
	return refused.Trust(s.server)
}

// SetAutoReconnect turns reconnecting on or off. Turning it off also ends the
// attempts under way.
func (m *Manager) SetAutoReconnect(owner uint, id string, on bool) error {
	s, err := m.session(owner, id)
	if err != nil {
		return err
	}
	s.setAutoReconnect(on)
	return nil
}
