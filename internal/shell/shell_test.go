package shell

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"klustr/internal/servers"

	"golang.org/x/crypto/ssh"
)

// testServer is an SSH server whose shell greets and repeats what it is sent.
// No command of this machine is ever run.
type testServer struct {
	port   int
	signer ssh.Signer
	frozen atomic.Bool
	down   atomic.Bool

	mu     sync.Mutex
	logins int
	open   map[net.Conn]bool
}

// frozenConn swallows everything once the server is frozen, as a cut cable does.
type frozenConn struct {
	net.Conn
	ts *testServer
}

func (c frozenConn) Read(p []byte) (int, error) {
	for {
		n, err := c.Conn.Read(p)
		if err != nil || !c.ts.frozen.Load() {
			return n, err
		}
	}
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ts := &testServer{port: ln.Addr().(*net.TCPAddr).Port, signer: signer, open: map[net.Conn]bool{}}
	t.Cleanup(func() { _ = ln.Close(); ts.drop() })
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			if ts.down.Load() {
				_ = nc.Close()
				continue
			}
			go ts.serve(nc)
		}
	}()
	return ts
}

func (ts *testServer) serve(nc net.Conn) {
	cfg := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
		ts.mu.Lock()
		defer ts.mu.Unlock()
		ts.logins++
		if string(pw) != "s3cret" {
			return nil, errors.New("wrong password")
		}
		return nil, nil
	}}
	ts.mu.Lock()
	cfg.AddHostKey(ts.signer)
	ts.mu.Unlock()
	conn, chans, reqs, err := ssh.NewServerConn(frozenConn{nc, ts}, cfg)
	if err != nil {
		return
	}
	ts.mu.Lock()
	ts.open[nc] = true
	ts.mu.Unlock()
	defer func() {
		_ = conn.Close()
		ts.mu.Lock()
		delete(ts.open, nc)
		ts.mu.Unlock()
	}()
	go ssh.DiscardRequests(reqs)
	for nch := range chans {
		ch, creqs, err := nch.Accept()
		if err != nil {
			return
		}
		go func() {
			for req := range creqs {
				_ = req.Reply(true, nil)
				if req.Type == "shell" {
					go echo(ch)
				}
			}
		}()
	}
}

func echo(ch ssh.Channel) {
	_, _ = io.WriteString(ch, "ready\n")
	lines := bufio.NewScanner(ch)
	for lines.Scan() {
		if lines.Text() == "exit" {
			_, _ = ch.SendRequest("exit-status", false, []byte{0, 0, 0, 3})
			break
		}
		_, _ = io.WriteString(ch, "got "+lines.Text()+"\n")
	}
	_ = ch.Close()
}

func (ts *testServer) drop() {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	for c := range ts.open {
		_ = c.Close()
	}
}

func (ts *testServer) counts() (logins, open int) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.logins, len(ts.open)
}

// screen stands in for the windows.
type screen struct {
	mu     sync.Mutex
	states map[string][]Info
	out    map[string]*strings.Builder
}

type sink struct {
	s  *screen
	id string
}

func (w sink) Write(p []byte) (int, error) {
	w.s.mu.Lock()
	defer w.s.mu.Unlock()
	if w.s.out[w.id] == nil {
		w.s.out[w.id] = &strings.Builder{}
	}
	return w.s.out[w.id].Write(p)
}
func (sink) Close() error { return nil }

func (s *screen) text(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.out[id] == nil {
		return ""
	}
	return s.out[id].String()
}

func (s *screen) history(id string) []Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Info{}, s.states[id]...)
}

func (s *screen) last(id string) Info {
	h := s.history(id)
	if len(h) == 0 {
		return Info{}
	}
	return h[len(h)-1]
}

func (s *screen) await(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(15 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("waited in vain: %s", what)
		}
	}
}

func (s *screen) awaitState(t *testing.T, id string, want State) Info {
	t.Helper()
	s.await(t, "state "+string(want), func() bool { return s.last(id).State == want })
	return s.last(id)
}

func newTestManager(t *testing.T) (*Manager, *screen) {
	t.Helper()
	// Host keys are read from and written to these, never the user's own.
	home := t.TempDir()
	for _, name := range []string{"HOME", "XDG_CONFIG_HOME", "USERPROFILE", "AppData"} {
		t.Setenv(name, home)
	}
	s := &screen{states: map[string][]Info{}, out: map[string]*strings.Builder{}}
	m := NewManager(Events{
		State: func(_ uint, info Info) {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.states[info.ID] = append(s.states[info.ID], info)
		},
		Output: func(_ uint, id string) io.WriteCloser { return sink{s, id} },
	})
	m.delays = []time.Duration{20 * time.Millisecond, 20 * time.Millisecond, 20 * time.Millisecond}
	t.Cleanup(m.Shutdown)
	return m, s
}

const window = 7

func open(t *testing.T, m *Manager, ts *testServer, secret string, auto bool) string {
	t.Helper()
	info, err := m.Open(window, servers.Server{Host: "127.0.0.1", Port: ts.port, User: "me", Auth: servers.AuthPassword}, secret, auto)
	if err != nil {
		t.Fatal(err)
	}
	return info.ID
}

func connect(t *testing.T, m *Manager, id string) {
	t.Helper()
	if err := m.Connect(t.Context(), window, id); err != nil {
		t.Fatal(err)
	}
}

// connected opens a session and confirms the server's key.
func connected(t *testing.T, m *Manager, s *screen, ts *testServer, auto bool) string {
	t.Helper()
	id := open(t, m, ts, "s3cret", auto)
	connect(t, m, id)
	s.await(t, "a first answer", func() bool { st := s.last(id).State; return st == Connected || st == Failed })
	if info := s.last(id); info.State == Failed {
		if info.HostKey.Fingerprint == "" {
			t.Fatalf("not connected: %+v", info)
		}
		if err := m.TrustHostKey(window, id, info.HostKey.Fingerprint); err != nil {
			t.Fatal(err)
		}
		connect(t, m, id)
	}
	s.awaitState(t, id, Connected)
	return id
}

func TestSessionsAreIndependent(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	a := connected(t, m, s, ts, false)
	b := connected(t, m, s, ts, false)
	m.Input(window, a, "one\n")
	m.Input(window, b, "two\n")
	s.await(t, "both answers", func() bool {
		return strings.Contains(s.text(a), "got one") && strings.Contains(s.text(b), "got two")
	})
	if strings.Contains(s.text(a), "two") {
		t.Error("the sessions share their output")
	}
	if _, open := ts.counts(); open != 2 {
		t.Errorf("%d connections, want 2", open)
	}

	// Another window gets nowhere near them.
	m.Input(window+1, a, "stolen\n")
	if err := m.Disconnect(window+1, a); err == nil {
		t.Error("another window may disconnect the session")
	}
	m.CloseAll(window + 1)

	if err := m.Disconnect(window, a); err != nil {
		t.Fatal(err)
	}
	s.awaitState(t, a, Disconnected)
	m.Input(window, b, "three\n")
	s.await(t, "the other session", func() bool { return strings.Contains(s.text(b), "got three") })
	if strings.Contains(s.text(a), "stolen") || m.ActiveCount(window) != 1 {
		t.Errorf("active = %d", m.ActiveCount(window))
	}
	m.Close(window, b)
	m.Close(window, b)
	s.await(t, "the connections to close", func() bool { _, open := ts.counts(); return open == 0 })
}

func TestExitDoesNotReconnect(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	id := connected(t, m, s, ts, true)
	logins, _ := ts.counts()
	m.Input(window, id, "exit\n")
	if info := s.awaitState(t, id, Disconnected); info.Problem != "" {
		t.Errorf("problem = %q", info.Problem)
	}
	time.Sleep(100 * time.Millisecond)
	if got, _ := ts.counts(); got != logins {
		t.Error("it signed in again")
	}
}

func TestCheckRunsOnTheSameConnection(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	m.interval = 50 * time.Millisecond
	id := connected(t, m, s, ts, false)
	logins, _ := ts.counts()
	checks := func() (n int) {
		for _, info := range s.history(id) {
			if info.State == Checking {
				n++
			}
		}
		return n
	}
	m.Input(window, id, "during a check\n")
	s.await(t, "three checks", func() bool { return checks() >= 3 && s.last(id).State == Connected })
	info := s.last(id)
	if info.LastCheckAt == "" || info.LatencyMillis < 0 {
		t.Errorf("info = %+v", info)
	}
	if got, open := ts.counts(); got != logins || open != 1 {
		t.Errorf("%d more logins, %d connections", got-logins, open)
	}
	if got := s.text(id); got != "ready\ngot during a check\n" {
		t.Errorf("the checks show in the output: %q", got)
	}
}

func TestSilentServerIsNoticed(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	m.interval, m.timeout = 100*time.Millisecond, 200*time.Millisecond
	id := connected(t, m, s, ts, false)
	ts.frozen.Store(true)
	info := s.awaitState(t, id, Lost)
	if info.Problem != "the server does not answer" || info.Active() {
		t.Errorf("info = %+v", info)
	}
	ts.frozen.Store(false)
	connect(t, m, id)
	s.awaitState(t, id, Connected)
	if h := s.history(id); h[len(h)-2].State != Reconnecting && h[len(h)-3].State != Reconnecting {
		t.Errorf("no reconnecting in %+v", h)
	}
}

func TestAutoReconnect(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	id := connected(t, m, s, ts, true)
	m.Input(window, id, "typed before\n")
	s.await(t, "the answer", func() bool { return strings.Contains(s.text(id), "got typed before") })
	ts.drop()
	s.await(t, "a second shell", func() bool { return strings.Count(s.text(id), "ready") == 2 })
	s.awaitState(t, id, Connected)
	if strings.Count(s.text(id), "got typed before") != 1 {
		t.Error("the old command was sent again")
	}
	if _, open := ts.counts(); open != 1 {
		t.Errorf("%d connections", open)
	}

	// The number of attempts is limited.
	ts.down.Store(true)
	ts.drop()
	info := s.awaitState(t, id, Failed)
	if info.Attempt != len(m.delays) || info.Problem == "" {
		t.Errorf("info = %+v", info)
	}
	ts.down.Store(false)
	connect(t, m, id)
	s.awaitState(t, id, Connected)
}

func TestReconnectingCanBeCancelled(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	m.delays = []time.Duration{time.Hour}
	id := connected(t, m, s, ts, true)
	ts.drop()
	if info := s.awaitState(t, id, Reconnecting); info.NextAttemptAt == "" || !info.Active() {
		t.Errorf("info = %+v", info)
	}
	if err := m.Disconnect(window, id); err != nil {
		t.Fatal(err)
	}
	s.awaitState(t, id, Disconnected)

	connect(t, m, id)
	s.awaitState(t, id, Connected)
	ts.drop()
	s.awaitState(t, id, Reconnecting)
	if err := m.SetAutoReconnect(window, id, false); err != nil {
		t.Fatal(err)
	}
	s.awaitState(t, id, Disconnected)
}

func TestReconnectNeverDoublesTheConnection(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	id := connected(t, m, s, ts, true)
	for range 5 {
		connect(t, m, id)
	}
	s.awaitState(t, id, Connected)
	s.await(t, "one connection", func() bool { _, open := ts.counts(); return open == 1 })
	m.Input(window, id, "still one\n")
	s.await(t, "the answer", func() bool { return strings.Contains(s.text(id), "got still one") })
}

func TestRefusedSignInIsNotRepeated(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	connected(t, m, s, ts, false) // Confirms the host key.
	id := open(t, m, ts, "", true)
	connect(t, m, id)
	if info := s.awaitState(t, id, Failed); info.Needs != servers.NeedsPassword || info.WasConnected {
		t.Errorf("without a password: %+v", info)
	}
	logins, _ := ts.counts()
	if err := m.SetSecret(window, id, "wrong"); err != nil {
		t.Fatal(err)
	}
	connect(t, m, id)
	s.await(t, "the refusal", func() bool { return strings.Contains(s.last(id).Problem, "refused") })
	time.Sleep(100 * time.Millisecond)
	// One attempt may offer the password by two methods.
	if got, _ := ts.counts(); got-logins > 2 {
		t.Errorf("the refused password was sent %d times", got-logins)
	}
	for _, info := range s.history(id) {
		if strings.Contains(info.Problem, "wrong") {
			t.Errorf("the password shows in %q", info.Problem)
		}
	}
	if err := m.SetSecret(window, id, "s3cret"); err != nil {
		t.Fatal(err)
	}
	connect(t, m, id)
	s.awaitState(t, id, Connected)
}

func TestHostKeyIsConfirmedByFingerprint(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	id := open(t, m, ts, "s3cret", false)
	connect(t, m, id)
	info := s.awaitState(t, id, Failed)
	if info.HostKey.Fingerprint != ssh.FingerprintSHA256(ts.signer.PublicKey()) {
		t.Fatalf("info = %+v", info)
	}
	if logins, _ := ts.counts(); logins != 0 {
		t.Error("the password went to a server nobody vouched for")
	}
	if err := m.TrustHostKey(window, id, "SHA256:other"); err == nil {
		t.Error("another fingerprint is trusted")
	}
}

func TestChangedHostKeyIsRefused(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	id := connected(t, m, s, ts, true)
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	other, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	logins, _ := ts.counts()
	ts.mu.Lock()
	ts.signer = other
	ts.mu.Unlock()
	ts.drop()
	info := s.awaitState(t, id, Failed)
	if info.HostKey.Fingerprint != "" || !strings.Contains(info.Problem, "not the one on record") {
		t.Errorf("info = %+v", info)
	}
	if err := m.TrustHostKey(window, id, ssh.FingerprintSHA256(other.PublicKey())); err == nil {
		t.Error("a changed key may be trusted")
	}
	if got, _ := ts.counts(); got != logins {
		t.Error("the password went to the other server")
	}
}

// A session whose key was removed stays connected and signs in again only with
// what the saved server uses by then.
func TestKeyRemoved(t *testing.T) {
	key := servers.Server{ID: "a", Host: "h", Port: 22, User: "me", Auth: servers.AuthKey, KeyPath: "/k/old"}
	var used []servers.Server
	m := NewManager(Events{State: func(uint, Info) {}})
	m.dial = func(_ context.Context, s servers.Server, secret string) (*servers.Link, error) {
		used = append(used, s)
		return nil, errors.New(secret)
	}
	saved := key
	saved.KeyPath = ""
	m.SetLogin(func(string) (servers.Server, string, error) { return saved, "new phrase", nil })
	byHand := key
	byHand.ID = ""
	for _, s := range []servers.Server{key, byHand, {ID: "b", Host: "h", User: "me", Auth: servers.AuthKey, KeyPath: "/k/other"}} {
		if _, err := m.Open(window, s, "phrase", false); err != nil {
			t.Fatal(err)
		}
	}
	m.KeyRemoved(servers.RemovedKey{Paths: []string{"/k/old"}})
	dial := func(id string) error {
		_, err := m.sessions[id].dial(t.Context())
		return err
	}
	var refused *servers.SignInError
	if err := dial("dedicated-1"); !errors.As(err, &refused) || err.Error() != servers.ErrNoKey.Error() {
		t.Errorf("%v", err)
	}
	if err := dial("dedicated-2"); !errors.As(err, &refused) || len(used) != 0 {
		t.Errorf("%v, %+v", err, used)
	}
	if err := dial("dedicated-3"); err.Error() != "phrase" {
		t.Errorf("another key was forgotten: %v", err)
	}
	saved.KeyPath = "/k/new"
	if err := dial("dedicated-1"); err.Error() != "new phrase" || used[1].KeyPath != "/k/new" {
		t.Errorf("%v, %+v", err, used)
	}
}
