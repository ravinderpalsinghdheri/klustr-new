package servers

import (
	"bytes"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

func TestCheckReadsMetrics(t *testing.T) {
	ts := newTestServer(t)
	ts.stub(t, "systemctl", `case "$*" in
*failed*) echo "backup.service loaded failed failed Nightly backup" ;;
*) echo "nginx.service loaded active running A web server" ;;
esac`)
	m, id := connected(t, ts)
	st, err := m.Check(t.Context(), id, false)
	if err != nil || st.State != StateOnline || st.Problem != "" {
		t.Fatalf("check = %+v, %v", st, err)
	}
	if st.CPUPercent < 0 || st.MemPercent <= 0 || st.CPUs < 1 || st.OS == "" || st.UptimeSeconds <= 0 || st.Platform != platformLinux {
		t.Errorf("incomplete metrics: %+v", st)
	}
	if len(st.Failed) != 1 || st.Failed[0] != "backup" || len(st.Services) != 1 || st.Services[0].Name != "nginx" {
		t.Errorf("services = %+v, failed = %v", st.Services, st.Failed)
	}
	if !strings.HasPrefix(st.HostKey.Fingerprint, "SHA256:") {
		t.Errorf("host key = %+v", st.HostKey)
	}
}

func TestRefusedPasswordIsNotRepeated(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if err := m.SetSecret(id, "wrong"); err != nil {
		t.Fatal(err)
	}
	st, _ := m.Check(t.Context(), id, false)
	if st.State != StateAuth || st.Needs != NeedsPassword {
		t.Fatalf("status = %+v, want a password prompt", st)
	}
	tried := ts.loginCount()
	for range 3 {
		if st, _ = m.Check(t.Context(), id, false); st.State != StateAuth {
			t.Fatalf("status = %+v", st)
		}
	}
	if got := ts.loginCount(); got != tried {
		t.Errorf("%d more sign-in attempts after the refusal", got-tried)
	}
	if err := m.SetSecret(id, ts.password); err != nil {
		t.Fatal(err)
	}
	if st, _ = m.Check(t.Context(), id, false); st.State != StateOnline {
		t.Errorf("status with the right password = %+v", st)
	}
}

func TestChangedHostKeyIsRefused(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if st, _ := m.Check(t.Context(), id, false); st.State != StateOnline {
		t.Fatalf("status = %+v", st)
	}
	ts.mu.Lock()
	ts.signer = newSigner(t)
	ts.mu.Unlock()
	ts.dropAll()
	var st Status
	for range 50 {
		if st, _ = m.Check(t.Context(), id, false); st.State == StateHostKeyChanged {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if st.State != StateHostKeyChanged {
		t.Fatalf("status = %+v, want a changed host key", st)
	}
	if err := m.TrustHostKey(id, st.HostKey.Fingerprint); err == nil {
		t.Error("a changed key was trusted without forgetting the old one")
	}
	if err := m.ForgetHostKey(id); err != nil {
		t.Fatal(err)
	}
	if st, _ = m.Check(t.Context(), id, false); st.State != StateHostKey {
		t.Errorf("status after forgetting = %+v, want the question again", st)
	}
	if err := m.TrustHostKey(id, "SHA256:other"); err == nil {
		t.Error("trusted a fingerprint the server did not present")
	}
}

func TestKeyWithPassphrase(t *testing.T) {
	ts := newTestServer(t)
	path, public := writeKey(t, "open sesame")
	ts.key = public
	m := testManager(t)
	s := addServer(t, m, ts, Server{User: "me", Auth: AuthKey, KeyPath: path}, "")
	st, _ := m.Check(t.Context(), s.ID, false)
	if st.State != StateAuth || st.Needs != NeedsPassphrase {
		t.Fatalf("status = %+v, want a passphrase prompt", st)
	}
	if err := m.SetSecret(s.ID, "open sesame"); err != nil {
		t.Fatal(err)
	}
	st, _ = m.Check(t.Context(), s.ID, false)
	if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	if st, _ = m.Check(t.Context(), s.ID, false); st.State != StateOnline {
		t.Errorf("status = %+v", st)
	}
}

func TestSecretsStayOffDisk(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if st, _ := m.Check(t.Context(), id, false); st.State != StateOnline {
		t.Fatalf("status = %+v", st)
	}
	err := filepath.WalkDir(m.dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		raw, err := os.ReadFile(path)
		if bytes.Contains(raw, []byte(ts.password)) {
			t.Errorf("%s holds the password", path)
		}
		if info, _ := d.Info(); info.Mode().Perm() != 0o600 {
			t.Errorf("%s has mode %v", path, info.Mode())
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestOfflineServer(t *testing.T) {
	m := testManager(t)
	// Port 1 on loopback refuses at once.
	added, err := m.Add(Server{Host: "127.0.0.1", Port: 1, User: "me", Auth: AuthPassword}, "x")
	if err != nil {
		t.Fatal(err)
	}
	if st, _ := m.Check(t.Context(), added.ID, false); st.State != StateOffline || st.Problem == "" {
		t.Errorf("status = %+v", st)
	}
}

type syncBuffer struct {
	mu     sync.Mutex
	buf    bytes.Buffer
	closed bool
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}
func (b *syncBuffer) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	return nil
}
func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestTerminal(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	var out syncBuffer
	closed := make(chan error, 1)
	term, err := m.OpenTerminal(t.Context(), id, 80, 24, &out, func(err error) { closed <- err })
	if err != nil {
		t.Fatal(err)
	}
	m.ResizeTerminal(term, 100, 30)
	m.TerminalInput(term, "echo $((40+2))\n")
	m.TerminalInput(term, "exit 3\n")
	select {
	case err := <-closed:
		if err != nil {
			t.Errorf("a shell that exited reports %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the shell did not end")
	}
	has(t, out.String(), "42")
	if !out.closed {
		t.Error("the output was not closed before the callback")
	}

	term, err = m.OpenTerminal(t.Context(), id, 80, 24, &syncBuffer{}, func(err error) { closed <- err })
	if err != nil {
		t.Fatal(err)
	}
	m.StopTerminal(term)
	select {
	case <-closed:
	case <-time.After(10 * time.Second):
		t.Fatal("stopping did not end the shell")
	}
}

func TestAgent(t *testing.T) {
	ts := newTestServer(t)
	m := testManager(t)
	path, public := writeKey(t, "")
	ts.key = public
	s := addServer(t, m, ts, Server{User: "me", Auth: AuthAgent}, "")
	if st, _ := m.Check(t.Context(), s.ID, false); st.State != StateAuth || !strings.Contains(st.Problem, "SSH agent") {
		t.Errorf("without an agent: %+v", st)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	private, err := ssh.ParseRawPrivateKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	ring := agent.NewKeyring()
	if err := ring.Add(agent.AddedKey{PrivateKey: private, Comment: "held"}); err != nil {
		t.Fatal(err)
	}
	// Not t.TempDir: a socket path has to stay short.
	dir, err := os.MkdirTemp("", "agent")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { _ = agent.ServeAgent(ring, c); _ = c.Close() }()
		}
	}()
	t.Setenv("SSH_AUTH_SOCK", sock)
	if keys := m.LocalKeys(); len(keys) != 1 || !keys[0].InAgent || keys[0].Comment != "held" {
		t.Errorf("keys = %+v", keys)
	}
	st, err := m.Check(t.Context(), s.ID, true)
	if err != nil || st.State != StateHostKey {
		t.Fatalf("status = %+v, %v", st, err)
	}
	if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	if st, _ := m.Check(t.Context(), s.ID, true); st.State != StateOnline {
		t.Errorf("status = %+v", st)
	}
}
