package audit

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"log"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite" // The history file.
)

// Session types.
const (
	TypeShared    = "shared"
	TypeTerminal  = "terminal"
	TypeDedicated = "dedicated-shell"
)

// Session states.
const (
	StatusConnecting   = "connecting"
	StatusConnected    = "connected"
	StatusDisconnected = "disconnected"
	StatusFailed       = "failed"
	// StatusInterrupted is a session Nemesis stopped in the middle of: its end
	// was never seen.
	StatusInterrupted = "interrupted"
)

// Event types.
const (
	EventInitiated     = "initiated"
	EventConnected     = "connected"
	EventAuthFailed    = "auth-failed"
	EventConnectFailed = "connect-failed"
	// EventTimedOut is a connection that got no answer in time.
	EventTimedOut        = "timed-out"
	EventLost            = "lost"
	EventReconnecting    = "reconnecting"
	EventReconnected     = "reconnected"
	EventTerminalOpened  = "terminal-opened"
	EventTerminalClosed  = "terminal-closed"
	EventDisconnected    = "disconnected"
	EventInterrupted     = "interrupted"
	EventBookmarkAdded   = "bookmark-added"
	EventBookmarkRemoved = "bookmark-removed"
)

// Who started a session.
const (
	ByUser       = "user"
	ByBackground = "background-check"
	ByReconnect  = "auto-reconnect"
)

// Event sources.
const (
	SourceNemesis = "nemesis"
	SourceUser    = "user"
)

// queueSize bounds what waits to be written. A burst beyond it is dropped
// rather than held in memory or allowed to block a connection.
const queueSize = 2048

const maxText = 1024

// Start describes a connection as it begins. It never holds a secret.
type Start struct {
	ServerID    string
	ServerName  string
	Environment string
	Host        string
	Port        int
	RemoteUser  string
	Type        string
	InitiatedBy string
	At          time.Time
}

// Recorder writes the history. A nil Recorder records nothing, so code that
// runs without one needs no checks.
type Recorder struct {
	db   *sql.DB
	user string
	now  func() time.Time

	ops     chan op
	stop    chan struct{}
	stopped chan struct{}
	closed  atomic.Bool
	closeMu sync.RWMutex

	dropped atomic.Int64
	failed  atomic.Int64
	lastErr atomic.Pointer[string]

	liveMu sync.Mutex
	live   map[string]*Session

	onChange atomic.Pointer[func()]
}

// SetOnChange registers cb to hear that the history changed. It is called from
// the writer once the queue is empty, so a burst of writes is one call; cb
// must not block.
func (r *Recorder) SetOnChange(cb func()) {
	if r != nil {
		r.onChange.Store(&cb)
	}
}

type op struct {
	run  func(*sql.DB) error
	done chan error
}

// DefaultPath is the history file beside the saved servers.
func DefaultPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "klustr", "audit.db")
}

// CurrentUser is the operating-system account Nemesis runs as. Nemesis has no
// sign-in of its own, so this is the identity of whoever uses it.
func CurrentUser() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	for _, k := range []string{"USER", "USERNAME"} {
		if v := os.Getenv(k); v != "" {
			return v
		}
	}
	return ""
}

// Open opens the history at path, creating it readable by this user only. A
// session left open by an earlier run is marked interrupted.
func Open(path string) (*Recorder, error) {
	if path == "" {
		return nil, errors.New("no configuration directory for this user")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// Created here first, so that nobody else can read it.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	_ = f.Close()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	if err := migrate(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	r := &Recorder{
		db: db, user: CurrentUser(), now: time.Now,
		ops: make(chan op, queueSize), stop: make(chan struct{}), stopped: make(chan struct{}),
		live: map[string]*Session{},
	}
	if err := r.interruptLeftovers(); err != nil {
		_ = db.Close()
		return nil, err
	}
	go r.write()
	return r, nil
}

// User is the identity recorded with every session.
func (r *Recorder) User() string {
	if r == nil {
		return ""
	}
	return r.user
}

func (r *Recorder) write() {
	defer close(r.stopped)
	for {
		select {
		case o := <-r.ops:
			r.apply(o)
		case <-r.stop:
			for {
				select {
				case o := <-r.ops:
					r.apply(o)
				default:
					return
				}
			}
		}
	}
}

func (r *Recorder) apply(o op) {
	err := o.run(r.db)
	if err != nil {
		r.failed.Add(1)
		msg := err.Error()
		r.lastErr.Store(&msg)
		log.Printf("audit: write failed: %v", err)
	}
	if o.done != nil {
		o.done <- err
	}
	if cb := r.onChange.Load(); cb != nil && len(r.ops) == 0 {
		(*cb)()
	}
}

// enqueue hands a write to the writer without waiting. It never blocks.
func (r *Recorder) enqueue(run func(*sql.DB) error) {
	r.closeMu.RLock()
	defer r.closeMu.RUnlock()
	if r.closed.Load() {
		r.dropped.Add(1)
		return
	}
	select {
	case r.ops <- op{run: run}:
	default:
		r.dropped.Add(1)
	}
}

// do runs a write the user asked for and waits for its result, behind any
// write already queued.
func (r *Recorder) do(run func(*sql.DB) error) error {
	r.closeMu.RLock()
	if r.closed.Load() {
		r.closeMu.RUnlock()
		return errors.New("the connection history is closed")
	}
	done := make(chan error, 1)
	select {
	case r.ops <- op{run: run, done: done}:
	case <-time.After(5 * time.Second):
		r.closeMu.RUnlock()
		return errors.New("the connection history is busy; try again")
	}
	r.closeMu.RUnlock()
	return <-done
}

// Close ends the sessions still open, waits for the queue and closes the file.
func (r *Recorder) Close() error {
	if r == nil {
		return nil
	}
	r.liveMu.Lock()
	open := make([]*Session, 0, len(r.live))
	for _, s := range r.live {
		open = append(open, s)
	}
	r.liveMu.Unlock()
	for _, s := range open {
		s.End("Nemesis was closed")
	}
	r.closeMu.Lock()
	if r.closed.Swap(true) {
		r.closeMu.Unlock()
		return nil
	}
	close(r.stop)
	r.closeMu.Unlock()
	<-r.stopped
	return r.db.Close()
}

// Health tells whether entries were lost, for the Logs view to show.
type Health struct {
	Dropped   int64  `json:"dropped"`
	Failed    int64  `json:"failed"`
	LastError string `json:"lastError"`
}

func (r *Recorder) Health() Health {
	if r == nil {
		return Health{}
	}
	h := Health{Dropped: r.dropped.Load(), Failed: r.failed.Load()}
	if e := r.lastErr.Load(); e != nil {
		h.LastError = *e
	}
	return h
}

// Begin records that a connection is being made. It returns the session to
// report the rest to; a nil Recorder returns a nil Session, which ignores
// everything.
func (r *Recorder) Begin(s Start) *Session {
	if r == nil {
		return nil
	}
	at := s.At
	if at.IsZero() {
		at = r.now()
	}
	sess := &Session{r: r, id: newID(), status: StatusConnecting}
	r.liveMu.Lock()
	r.live[sess.id] = sess
	r.liveMu.Unlock()
	osUser := r.user
	ms := millis(at)
	r.enqueue(func(db *sql.DB) error {
		_, err := db.Exec(`INSERT INTO sessions (id, server_id, server_name, environment, host, port, remote_user, os_user, type, initiated_by, started_at, status)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			sess.id, s.ServerID, clip(s.ServerName), clip(s.Environment), clip(s.Host), s.Port, clip(s.RemoteUser), osUser,
			s.Type, s.InitiatedBy, ms, StatusConnecting)
		if err != nil {
			return err
		}
		return insertEvent(db, sess.id, ms, EventInitiated, actorFor(s.InitiatedBy, osUser), SourceNemesis, initiatedText(s))
	})
	return sess
}

func actorFor(by, osUser string) string {
	if by == ByUser {
		return osUser
	}
	return ""
}

func initiatedText(s Start) string {
	switch s.InitiatedBy {
	case ByBackground:
		return "Connection started by a background status check"
	case ByReconnect:
		return "Connection started by an automatic reconnect"
	default:
		return "Connection started by the user"
	}
}

// Session is one connection's record. Its methods are safe on a nil Session
// and after it ended, when they do nothing.
type Session struct {
	r  *Recorder
	id string

	mu         sync.Mutex
	status     string
	reconnects int
	ended      bool
}

func (s *Session) ID() string {
	if s == nil {
		return ""
	}
	return s.id
}

// Connected records that the sign-in succeeded. sourceIP is the local address
// the connection leaves from, if known.
func (s *Session) Connected(sourceIP string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return
	}
	s.status = StatusConnected
	s.mu.Unlock()
	ms := millis(s.r.now())
	sourceIP = clip(sourceIP)
	s.r.enqueue(func(db *sql.DB) error {
		if _, err := db.Exec(`UPDATE sessions SET status = ?, connected_at = COALESCE(connected_at, ?), source_ip = CASE WHEN ? <> '' THEN ? ELSE source_ip END WHERE id = ?`,
			StatusConnected, ms, sourceIP, sourceIP, s.id); err != nil {
			return err
		}
		detail := "Signed in"
		if sourceIP != "" {
			detail += " from " + sourceIP
		}
		return insertEvent(db, s.id, ms, EventConnected, "", SourceNemesis, detail)
	})
}

// Reconnected records that a lost connection was made again.
func (s *Session) Reconnected(sourceIP string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return
	}
	s.status = StatusConnected
	s.reconnects++
	n := s.reconnects
	s.mu.Unlock()
	ms := millis(s.r.now())
	sourceIP = clip(sourceIP)
	s.r.enqueue(func(db *sql.DB) error {
		if _, err := db.Exec(`UPDATE sessions SET status = ?, reconnects = ?, source_ip = CASE WHEN ? <> '' THEN ? ELSE source_ip END WHERE id = ?`,
			StatusConnected, n, sourceIP, sourceIP, s.id); err != nil {
			return err
		}
		return insertEvent(db, s.id, ms, EventReconnected, "", SourceNemesis, "Connected again")
	})
}

// Event records something that happened during the session.
func (s *Session) Event(typ, detail string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	ended := s.ended
	s.mu.Unlock()
	if ended {
		return
	}
	ms := millis(s.r.now())
	detail = clip(detail)
	s.r.enqueue(func(db *sql.DB) error { return insertEvent(db, s.id, ms, typ, "", SourceNemesis, detail) })
}

// Fail ends a session whose connection was refused or could not be made. typ
// is EventAuthFailed, EventTimedOut or EventConnectFailed.
func (s *Session) Fail(typ, reason string) {
	s.finish(StatusFailed, typ, reason)
}

// End records that the connection closed, and why.
func (s *Session) End(reason string) {
	s.finish(StatusDisconnected, EventDisconnected, reason)
}

func (s *Session) finish(status, typ, reason string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return
	}
	s.ended = true
	// A session that never signed in did not disconnect: it failed.
	if status == StatusDisconnected && s.status == StatusConnecting {
		status = StatusFailed
	}
	s.mu.Unlock()
	s.r.liveMu.Lock()
	delete(s.r.live, s.id)
	s.r.liveMu.Unlock()
	ms := millis(s.r.now())
	reason = clip(reason)
	s.r.enqueue(func(db *sql.DB) error {
		if _, err := db.Exec(`UPDATE sessions SET status = ?, ended_at = ?, end_reason = ? WHERE id = ?`, status, ms, reason, s.id); err != nil {
			return err
		}
		return insertEvent(db, s.id, ms, typ, "", SourceNemesis, reason)
	})
}

func insertEvent(db *sql.DB, sessionID string, at int64, typ, actor, source, detail string) error {
	_, err := db.Exec(`INSERT INTO events (session_id, at, type, actor, source, detail) VALUES (?, ?, ?, ?, ?, ?)`,
		sessionID, at, typ, actor, source, detail)
	return err
}

func millis(t time.Time) int64 { return t.UTC().UnixMilli() }

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// clip keeps free text short and on one line.
func clip(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > maxText {
		s = strings.ToValidUTF8(s[:maxText], "")
	}
	return s
}
