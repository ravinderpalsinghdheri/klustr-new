package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func dialError(cause error) error {
	return fmt.Errorf("no connection to box:22: %w", &net.OpError{Op: "dial", Net: "tcp", Err: cause})
}

func TestDiagnose(t *testing.T) {
	online := hasNetwork
	defer func() { hasNetwork = online }()
	timeout := dialError(os.ErrDeadlineExceeded)
	for _, c := range []struct {
		err     error
		said    string
		offline bool
		want    string
	}{
		{err: dialError(syscall.ECONNREFUSED), want: FailRefused},
		{err: dialError(syscall.ECONNREFUSED), offline: true, want: FailRefused},
		{err: dialError(syscall.ENETUNREACH), want: FailNetwork},
		{err: dialError(syscall.EHOSTUNREACH), want: FailUnreachable},
		{err: dialError(syscall.EHOSTUNREACH), offline: true, want: FailNetwork},
		{err: timeout, want: FailTimeout},
		{err: timeout, offline: true, want: FailNetwork},
		{err: errTooSlow, want: FailTimeout},
		{err: errSilent, want: FailTimeout},
		{err: &net.OpError{Op: "read", Err: os.ErrDeadlineExceeded}, want: FailUnreachable},
		{err: &net.OpError{Op: "read", Err: syscall.ECONNRESET}, want: FailReset},
		{err: dialError(&net.DNSError{Err: "no such host", IsNotFound: true}), want: FailDNS},
		{err: dialError(&net.DNSError{Err: "server misbehaving"}), offline: true, want: FailNetwork},
		{err: &connectError{state: StateAuth, msg: "refused"}, want: FailAuth},
		{err: &connectError{state: StateHostKeyChanged, msg: "changed"}, want: FailHostKey},
		{err: &connectError{state: StateAuth, msg: "refused"}, said: "System is going down. Unprivileged users are not permitted to log in anymore.", want: FailShutdown},
		{err: errors.New("ssh: disconnect, reason 2: Too many authentication failures"), want: FailAuth},
		{err: io.EOF, said: "Exceeded MaxStartups", want: FailTooMany},
		{err: &textproto.Error{Code: 421, Msg: "Too many connections from this IP"}, want: FailTooMany},
		{err: &textproto.Error{Code: 530, Msg: "Login incorrect."}, want: FailAuth},
		{err: fmt.Errorf("%w: %w", errNoSFTP, io.EOF), want: FailSFTP},
		// Nothing here proves a reason, a full disk least of all.
		{err: io.EOF, want: FailUnknown},
		{err: errConnectionLost, want: FailUnknown},
	} {
		hasNetwork = func() bool { return !c.offline }
		if got := diagnose(c.err, c.said); got != c.want {
			t.Errorf("%v (said %q, offline %v) = %s, want %s", c.err, c.said, c.offline, got, c.want)
		}
	}
	for _, category := range []string{FailAuth, FailHostKey, FailSFTP, FailDNS, FailUnknown} {
		if passes(category) {
			t.Errorf("%s would be tried again on its own", category)
		}
	}
}

func wantLink(t *testing.T, link FileLink, err error, state, category string) {
	t.Helper()
	got := ""
	if link.Failure != nil {
		got = link.Failure.Category
	}
	if err != nil || link.State != state || got != category {
		t.Fatalf("link = %+v (failure %+v), %v, want %s %q", link, link.Failure, err, state, category)
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 500 {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("never happened: " + what)
}

func eventsOf(m *Manager, id string) string {
	var out []string
	for _, e := range m.FileLinkHistory(id) {
		out = append(out, strings.TrimSuffix(e.Event+":"+e.Category, ":"))
	}
	return strings.Join(out, " ")
}

func TestDisconnectAndReconnect(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	login := FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}
	link := openLink(t, m, login, "")
	if ts.live() != 2 {
		t.Fatalf("%d connections, want monitoring and files", ts.live())
	}
	big := noise(64 << 20)
	from := t.TempDir()
	write(t, from+"/big", big, 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"big"}, ToID: link.ID, ToDir: ts.home}
	copying, err := m.StartTransfer(t.Context(), r)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "some bytes arrive", func() bool { return m.Transfers()[0].DoneBytes > 0 || !m.allTransfers()[0].active() })

	closed, err := m.CloseFileLink(link.ID)
	wantLink(t, closed, err, LinkDisconnected, "")
	stopped := m.Transfers()[0]
	if stopped.State != TransferPaused || stopped.Error != "" {
		t.Errorf("transfer after Disconnect = %+v", stopped)
	}
	eventually(t, "only monitoring is left", func() bool { return ts.live() == 1 })
	wantState(t, m, ids[0], StateOnline)

	// Reconnect replaces a connection that is still there as well.
	link = openLink(t, m, login, "")
	link = openLink(t, m, login, "")
	eventually(t, "one fresh connection", func() bool { return ts.live() == 2 })
	if !link.Again || link.LastConnected == "" {
		t.Errorf("reconnected = %+v", link)
	}
	if _, err := m.RetryTransfer(t.Context(), copying.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, copying.ID); got.State != TransferSucceeded || read(t, ts.home+"/big") != big {
		t.Errorf("resumed = %+v", got)
	}
	down := t.TempDir()
	if got := runTransfer(t, m, TransferRequest{FromID: link.ID, FromDir: ts.home, Names: []string{"big"}, ToDir: down}); got.State != TransferSucceeded || read(t, down+"/big") != big {
		t.Errorf("download = %+v", got)
	}
	wantState(t, m, ids[0], StateOnline)

	ts.mu.Lock()
	ts.password = "changed"
	ts.mu.Unlock()
	if got := eventsOf(m, ids[0]); got != "reconnected disconnected reconnected disconnected connected" {
		t.Errorf("history = %s", got)
	}
	// It is there again after a restart, and holds no secret.
	raw, err := os.ReadFile(historyPath(m.dir))
	if err != nil || strings.Contains(string(raw), "s3cret") {
		t.Errorf("saved history = %s, %v", raw, err)
	}
	if again := newManagerAt(m.dir); len(again.FileLinkHistory(ids[0])) != 5 {
		t.Error("the history was not read back")
	}
	if err := m.Remove(ids[0]); err != nil || len(m.FileLinkHistory(ids[0])) != 0 {
		t.Errorf("history of a removed server: %v", err)
	}
}

func TestReconnectTriesAFewTimes(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	m.linkRetry = 20 * time.Millisecond
	login := FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}
	openLink(t, m, login, "")

	var mu sync.Mutex
	var seen []string
	var last int64
	m.SetFileLinkCallback(func(l FileLink) {
		mu.Lock()
		defer mu.Unlock()
		if l.Revision <= last {
			t.Errorf("revision %d after %d", l.Revision, last)
		}
		last = l.Revision
		seen = append(seen, fmt.Sprintf("%s %d/%d", l.State, l.Try, l.Tries))
	})
	ts.stop()
	eventually(t, "the loss is in the history", func() bool { return strings.HasPrefix(eventsOf(m, ids[0]), "lost") })
	if got := m.FileLinkHistory(ids[0])[0]; got.Category != FailRefused || !strings.Contains(got.Detail, "lost") {
		t.Errorf("lost = %+v", got)
	}
	mu.Lock()
	seen = nil
	mu.Unlock()
	link, err := m.OpenFileLink(t.Context(), login, "")
	wantLink(t, link, err, LinkFailed, FailRefused)
	if link.Failure.Attempt != 3 || !strings.Contains(link.Failure.Detail, "connection refused") {
		t.Errorf("failure = %+v", link.Failure)
	}
	mu.Lock()
	if want := []string{"disconnected", "connecting 1/3", "connecting 2/3", "connecting 3/3", "failed 0/0"}; !slices.Equal(seen, want[1:]) {
		t.Errorf("reported %q, want %q", seen, want[1:])
	}
	mu.Unlock()
	link, _ = m.OpenFileLink(t.Context(), login, "")
	if link.Failure.Attempt != 6 {
		t.Errorf("attempts go on counting: %+v", link.Failure)
	}

	ts.listen(t)
	link = openLink(t, m, login, "")
	if link.Failure != nil {
		t.Errorf("failure after connecting = %+v", link.Failure)
	}
	names(t, m, link.ID, "")
	if got := eventsOf(m, ids[0]); got != "reconnected reconnect-failed:refused reconnect-failed:refused lost:refused connected" {
		t.Errorf("history = %s", got)
	}
}

func TestDoubleClickSignsInOnce(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	before := ts.loginCount()
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if link, err := m.OpenFileLink(t.Context(), FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, ""); err != nil || link.State != LinkConnected {
				t.Errorf("link = %+v, %v", link, err)
			}
		})
	}
	wg.Wait()
	// A call that comes after the first has ended is a new Reconnect.
	if got := ts.loginCount() - before; got > 2 {
		t.Errorf("%d sign-ins", got)
	}
	eventually(t, "one connection for files", func() bool { return ts.live() == 2 })
}

func TestDisconnectGivesUpConnecting(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	m := testManager(t)
	s, err := m.Add(Server{Name: "mute", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, User: "me", Auth: AuthPassword}, "pw")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan FileLink, 1)
	go func() {
		link, _ := m.OpenFileLink(context.Background(), FileLogin{ServerID: s.ID, Protocol: ProtocolSFTP}, "")
		done <- link
	}()
	eventually(t, "it is connecting", func() bool { all := m.FileLinks(); return len(all) == 1 && all[0].State == LinkConnecting })
	began := time.Now()
	link, err := m.CloseFileLink(linkID(s.ID, ProtocolSFTP))
	wantLink(t, link, err, LinkDisconnected, "")
	if link := <-done; link.State != LinkDisconnected || link.Failure != nil {
		t.Errorf("given up = %+v", link)
	}
	if took := time.Since(began); took > 2*time.Second {
		t.Errorf("Disconnect took %s", took)
	}
	if got := eventsOf(m, s.ID); got != "" {
		t.Errorf("history = %s", got)
	}
}

func TestReasonsFromARealServer(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	m.linkRetry = time.Millisecond
	login := FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}
	set := func(fn func()) { ts.mu.Lock(); defer ts.mu.Unlock(); fn() }

	set(func() { ts.noFiles = true })
	link, err := m.OpenFileLink(t.Context(), login, "")
	wantLink(t, link, err, LinkFailed, FailSFTP)
	eventually(t, "nothing is left open", func() bool { return ts.live() == 1 })

	set(func() { ts.noFiles, ts.greeting = false, "Exceeded MaxStartups\r\n" })
	link, err = m.OpenFileLink(t.Context(), login, "")
	wantLink(t, link, err, LinkFailed, FailTooMany)
	if !strings.Contains(link.Failure.Detail, "The server said: Exceeded MaxStartups") {
		t.Errorf("detail = %q", link.Failure.Detail)
	}

	set(func() { ts.greeting, ts.password = "", "another" })
	before := ts.loginCount()
	link, err = m.OpenFileLink(t.Context(), login, "wr0ng-pass")
	wantLink(t, link, err, StateAuth, FailAuth)
	if !strings.Contains(link.Failure.Detail, "unable to authenticate") || strings.Contains(link.Failure.Detail, "wr0ng-pass") {
		t.Errorf("detail = %q", link.Failure.Detail)
	}
	if got := ts.loginCount() - before; got > 1 {
		t.Errorf("a refused password was tried %d times", got)
	}

	set(func() { ts.banner = "System is going down. Unprivileged users are not permitted to log in anymore." })
	link, err = m.OpenFileLink(t.Context(), login, "wr0ng-pass")
	wantLink(t, link, err, LinkFailed, FailShutdown)

	set(func() { ts.banner, ts.password, ts.signer = "Welcome", "s3cret", newSigner(t) })
	link, err = m.OpenFileLink(t.Context(), login, "s3cret")
	wantLink(t, link, err, StateHostKeyChanged, FailHostKey)
	wantState(t, m, ids[0], StateOnline)
	if got := m.FileLinkHistory(ids[0]); len(got) != 5 || got[0].Category != FailHostKey {
		t.Errorf("history = %+v", got)
	}
}

// TestFullAndReadOnlyDisks needs realServer with a full file system at /full and
// a read-only one at /readonly, both writable for the user otherwise.
func TestFullAndReadOnlyDisks(t *testing.T) {
	m, link, home := realServer(t)
	if link.Notice != "" {
		t.Errorf("a healthy disk = %q", link.Notice)
	}
	if !slices.ContainsFunc(m.FileLinkHistory(link.ServerID), func(e LinkEvent) bool { return e.Event == EventConnected }) {
		t.Error("no history")
	}
	if _, err := m.ListFiles(t.Context(), link.ID, "/full"); err != nil {
		t.Skip(err)
	}
	from := t.TempDir()
	write(t, from+"/f", noise(3<<20), 0o644)
	for dir, want := range map[string]error{"/full": errDiskFull, "/readonly": errReadOnlyFS} {
		got := runTransfer(t, m, TransferRequest{FromDir: from, Names: []string{"f"}, ToID: link.ID, ToDir: dir})
		if got.State != TransferFailed || !strings.Contains(got.Error, want.Error()) {
			t.Errorf("%s: %+v, want %q", dir, got, want)
		}
	}
	wantErr(t, m.CreateFolder(t.Context(), link.ID, "/readonly", "x"), errReadOnlyFS.Error())
	wantErr(t, m.CreateFolder(t.Context(), link.ID, "/etc", "x"), "permission denied")
	_, err := m.ListFiles(t.Context(), link.ID, "/root")
	wantErr(t, err, "permission denied")
	names(t, m, link.ID, home.Path)
}
