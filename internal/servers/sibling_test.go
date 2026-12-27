package servers

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// siblingOf signs in to ts with a file link of a Manager of its own.
func siblingOf(t *testing.T, m *Manager, serverID string) (*Manager, string) {
	t.Helper()
	s := m.Sibling()
	t.Cleanup(s.Shutdown)
	return s, openLink(t, s, FileLogin{ServerID: serverID, Protocol: ProtocolSFTP}, "").ID
}

func TestSiblingsLeaveEachOtherAlone(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if st, err := m.Check(t.Context(), id, false); err != nil || st.State != StateOnline {
		t.Fatalf("%+v, %v", st, err)
	}
	main := openLink(t, m, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "").ID
	s, link := siblingOf(t, m, id)
	if link != main || ts.live() != 3 {
		t.Fatalf("link %s and %s, %d connections", link, main, ts.live())
	}
	if _, err := s.CloseFileLink(link); err != nil {
		t.Fatal(err)
	}
	names(t, m, main, ts.home)
	if _, err := s.ListFiles(t.Context(), link, ""); err == nil {
		t.Error("the closed link still lists files")
	}
	if got := s.FileLinkHistory(id); len(got) < 3 {
		t.Errorf("the history is not shared: %+v", got)
	}

	openLink(t, s, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "")
	if _, err := m.CloseFileLink(main); err != nil {
		t.Fatal(err)
	}
	names(t, s, link, ts.home)

	m.SetReadOnly(true)
	wantErr(t, s.CreateFolder(t.Context(), link, ts.home, "x"), "read-only")
	m.SetReadOnly(false)

	// The main window is closed; the other one goes on.
	m.Shutdown()
	names(t, s, link, ts.home)
	write(t, ts.home+"/a", "text", 0o644)
	down := t.TempDir()
	if got := runTransfer(t, s, TransferRequest{FromID: link, FromDir: ts.home, Names: []string{"a"}, ToDir: down}); got.State != TransferSucceeded {
		t.Errorf("%+v", got)
	}
}

func TestSiblingForgetsARemovedServer(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	s, link := siblingOf(t, m, id)
	if err := m.Remove(id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListFiles(t.Context(), link, ""); err == nil || len(s.FileLinks()) != 0 {
		t.Errorf("still there: %v, %+v", err, s.FileLinks())
	}
	s.Shutdown()
	if len(m.siblings) != 0 {
		t.Error("a sibling that ended is still known")
	}
}

func TestChecksums(t *testing.T) {
	ts, other := newTestServer(t), newTestServer(t)
	m, id := connected(t, ts)
	second := addServer(t, m, other, Server{Name: "second", User: "me", Auth: AuthPassword}, other.password)
	s, link := siblingOf(t, m, id)
	shown, err := s.OpenFileLink(t.Context(), FileLogin{ServerID: second.ID, Protocol: ProtocolSFTP}, "")
	if err != nil || shown.State != StateHostKey {
		t.Fatalf("%+v, %v", shown, err)
	}
	if err := s.TrustFileLinkHostKey(shown.ID, shown.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	link2 := openLink(t, s, FileLogin{ServerID: second.ID, Protocol: ProtocolSFTP}, "").ID

	from := t.TempDir()
	odd := "it's $(odd)\n name"
	write(t, from+"/d/big", noise(3<<20), 0o600)
	write(t, from+"/d/"+odd, "x", 0o644)
	write(t, from+"/d/empty", "", 0o644)
	run := func(r TransferRequest, checked, sizeOnly int) Transfer {
		t.Helper()
		got := runTransfer(t, s, r)
		if got.State != TransferSucceeded || got.CheckedItems != checked || got.SizeOnlyItems != sizeOnly {
			t.Fatalf("%s, %d checked, %d by size: %s", got.State, got.CheckedItems, got.SizeOnlyItems, got.Error)
		}
		return got
	}
	run(TransferRequest{FromDir: from, Names: []string{"d"}, ToID: link, ToDir: ts.home}, 3, 0)
	run(TransferRequest{FromID: link, FromDir: ts.home, Names: []string{"d"}, ToID: link2, ToDir: other.home}, 3, 0)
	down := t.TempDir()
	run(TransferRequest{FromID: link2, FromDir: other.home, Names: []string{"d"}, ToDir: down}, 3, 0)
	if read(t, down+"/d/big") != read(t, from+"/d/big") || read(t, down+"/d/"+odd) != "x" {
		t.Error("the copy differs")
	}
	// Within one server.
	write(t, ts.home+"/in/keep", "", 0o644)
	run(TransferRequest{FromID: link, FromDir: ts.home, Names: []string{"d"}, ToID: link, ToDir: ts.home + "/in"}, 3, 0)

	// The other window works as it did.
	main := openLink(t, m, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "").ID
	if got := runTransfer(t, m, TransferRequest{FromID: main, FromDir: ts.home, Names: []string{"d"}, ToDir: t.TempDir()}); got.State != TransferSucceeded || got.CheckedItems+got.SizeOnlyItems != 0 {
		t.Errorf("%+v", got)
	}
}

func TestChecksumDiffersOrIsMissing(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	s, link := siblingOf(t, m, id)
	from := t.TempDir()
	write(t, from+"/a", "text", 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"a"}, ToID: link, ToDir: ts.home}

	ts.stub(t, "sha256sum", "cat >/dev/null; echo "+strings.Repeat("0", 64)+"  -")
	got := runTransfer(t, s, r)
	if got.State != TransferFailed || got.CheckedItems != 0 || !strings.Contains(got.Error, "does not match the original") {
		t.Fatalf("%+v", got)
	}
	if _, err := os.Stat(ts.home + "/a"); err == nil {
		t.Error("a copy that differs has the final name")
	}
	noParts(t, ts.home)

	ts.stub(t, "sha256sum", "exit 1")
	openLink(t, s, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "")
	if got := runTransfer(t, s, r); got.State != TransferSucceeded || got.CheckedItems != 0 || got.SizeOnlyItems != 1 {
		t.Fatalf("%+v", got)
	}
}

func TestChecksumAfterABreak(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	s, link := siblingOf(t, m, id)
	from := t.TempDir()
	write(t, from+"/big", noise(24<<20), 0o644)
	ts.budget.Store(9 << 20)
	started, err := s.StartTransfer(t.Context(), TransferRequest{FromDir: from, Names: []string{"big"}, ToID: link, ToDir: ts.home})
	if err != nil {
		t.Fatal(err)
	}
	if got := ended(t, s, started.ID); got.State != TransferFailed || got.DoneBytes == 0 {
		t.Fatalf("%+v", got)
	}
	openLink(t, s, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "")
	// As after a long break: nothing is known of what was sent before.
	tr, _ := s.findTransfer(started.ID)
	tr.items[0].sum = nil
	if _, err := s.RetryTransfer(t.Context(), started.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, s, started.ID); got.State != TransferSucceeded || got.CheckedItems != 1 {
		t.Fatalf("%+v", got)
	}
	if read(t, ts.home+"/big") != read(t, from+"/big") {
		t.Error("the copy differs")
	}
}

func TestGate(t *testing.T) {
	g := newGate(1)
	if err := g.enter(t.Context()); err != nil {
		t.Fatal(err)
	}
	gone, cancel := context.WithCancel(t.Context())
	left := make(chan error, 1)
	go func() { left <- g.enter(gone) }()
	in := make(chan int, 3)
	time.Sleep(20 * time.Millisecond)
	for i := range 3 {
		go func() { _ = g.enter(t.Context()); in <- i }()
	}
	cancel()
	if <-left == nil {
		t.Error("a cancelled caller was let in")
	}
	select {
	case <-in:
		t.Fatal("too many at once")
	case <-time.After(50 * time.Millisecond):
	}
	g.set(3)
	<-in
	<-in
	select {
	case <-in:
		t.Fatal("more than the new limit")
	case <-time.After(50 * time.Millisecond):
	}
	g.leave()
	<-in
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.inside != 3 || len(g.waiting) != 0 {
		t.Errorf("%d inside, %d waiting", g.inside, len(g.waiting))
	}
}
