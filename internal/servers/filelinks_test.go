package servers

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func openLink(t *testing.T, m *Manager, login FileLogin, secret string) FileLink {
	t.Helper()
	link, err := m.OpenFileLink(t.Context(), login, secret)
	if err != nil || link.State != LinkConnected {
		t.Fatalf("link = %+v, %v", link, err)
	}
	return link
}

// ftpLogin saves a server and returns how to reach ts as its FTP side.
func ftpLogin(t *testing.T, m *Manager, ts *ftpServer, protocol string) FileLogin {
	t.Helper()
	s, err := m.Add(Server{Name: "box", Host: "127.0.0.1", Port: 22, User: "me", Auth: AuthPassword}, "ssh password")
	if err != nil {
		t.Fatal(err)
	}
	return FileLogin{ServerID: s.ID, Protocol: protocol, Port: ts.addr.Port}
}

func names(t *testing.T, m *Manager, id, dir string) string {
	t.Helper()
	listing, err := m.ListFiles(t.Context(), id, dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range listing.Entries {
		out = append(out, e.Name)
	}
	return strings.Join(out, " ")
}

func waitState(t *testing.T, m *Manager, id, want string) Transfer {
	t.Helper()
	for range 500 {
		for _, tr := range m.Transfers() {
			if tr.ID == id && tr.State == want {
				return tr
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("transfers = %+v, want one %s", m.Transfers(), want)
	return Transfer{}
}

func TestSFTPLinkIsItsOwnConnection(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	write(t, ts.home+"/a", "hello", 0o640)
	login := FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}
	link := openLink(t, m, login, "")
	if link.Address != "127.0.0.1" || link.User != "me" || link.Port != ts.addr.Port {
		t.Errorf("link = %+v", link)
	}
	if got := names(t, m, link.ID, ""); !strings.Contains(got, "a") {
		t.Errorf("files = %q", got)
	}
	if err := m.SetFileMode(t.Context(), link.ID, ts.home, []string{"a"}, 0o600); err != nil {
		t.Error(err)
	}
	down := t.TempDir()
	if got := runTransfer(t, m, TransferRequest{FromID: link.ID, FromDir: ts.home, Names: []string{"a"}, ToDir: down}); got.State != TransferSucceeded || got.FromName != "web" {
		t.Errorf("download = %+v", got)
	}
	if closed, err := m.CloseFileLink(link.ID); err != nil || closed.State != LinkDisconnected {
		t.Errorf("closed = %+v, %v", closed, err)
	}
	_, err := m.ListFiles(t.Context(), link.ID, "")
	wantErr(t, err, "not connected")
	wantState(t, m, ids[0], StateOnline)
	if _, err := m.ListFiles(t.Context(), ids[0], ""); err != nil {
		t.Errorf("the monitored connection: %v", err)
	}

	// And the other way round: Disconnect leaves the link alone.
	link = openLink(t, m, login, "")
	if err := m.Disconnect(ids[0]); err != nil {
		t.Fatal(err)
	}
	names(t, m, link.ID, "")

	lost := make(chan FileLink, 1)
	m.SetFileLinkCallback(func(l FileLink) {
		if l.State != LinkFailed {
			return
		}
		select {
		case lost <- l:
		default:
		}
	})
	ts.dropAll()
	select {
	case l := <-lost:
		if l.State != LinkFailed || l.ID != link.ID {
			t.Errorf("lost = %+v", l)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the lost link was not reported")
	}
	openLink(t, m, login, "")
}

func TestSFTPLinkSignIn(t *testing.T) {
	ts := newTestServer(t)
	m := testManager(t)
	s := addServer(t, m, ts, Server{Name: "web", User: "me", Auth: AuthPassword}, "")
	login := FileLogin{ServerID: s.ID, Protocol: ProtocolSFTP}
	link, err := m.OpenFileLink(t.Context(), login, "")
	if err != nil || link.State != StateAuth || link.Needs != NeedsPassword {
		t.Fatalf("without a password = %+v, %v", link, err)
	}
	link, _ = m.OpenFileLink(t.Context(), login, ts.password)
	if link.State != StateHostKey || link.HostKey.Fingerprint == "" {
		t.Fatalf("unknown host key = %+v", link)
	}
	wantErr(t, m.TrustFileLinkHostKey(link.ID, "SHA256:other"), "changed meanwhile")
	if err := m.TrustFileLinkHostKey(link.ID, link.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	openLink(t, m, login, "")
	if m.secret(s.ID) != "" {
		t.Error("the password typed here became the server's")
	}
	link, _ = m.OpenFileLink(t.Context(), login, "wrong")
	if link.State != StateAuth || strings.Contains(link.Problem, "wrong") {
		t.Errorf("wrong password = %+v", link)
	}
	ts.mu.Lock()
	ts.signer = newSigner(t)
	ts.mu.Unlock()
	link, _ = m.OpenFileLink(t.Context(), login, ts.password)
	if link.State != StateHostKeyChanged {
		t.Errorf("changed host key = %+v", link)
	}
	wantErr(t, m.TrustFileLinkHostKey(link.ID, link.HostKey.Fingerprint), "changed meanwhile")
	if err := m.Remove(s.ID); err != nil || len(m.FileLinks()) != 0 {
		t.Errorf("links left after removing the server: %+v, %v", m.FileLinks(), err)
	}
}

func TestPauseAndResume(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	from := t.TempDir()
	// Fast machines finish small copies before the pause.
	text := noise(48 << 20)
	write(t, from+"/big", text, 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"big"}, ToID: ids[0], ToDir: ts.home}
	pause := func() Transfer {
		started, err := m.StartTransfer(t.Context(), r)
		if err != nil {
			t.Fatal(err)
		}
		for {
			tr := m.Transfers()[0]
			if tr.DoneBytes > 0 {
				break
			}
			time.Sleep(time.Millisecond)
		}
		if err := m.PauseTransfer(started.ID); err != nil {
			t.Fatal(err)
		}
		return waitState(t, m, started.ID, TransferPaused)
	}
	paused := pause()
	if paused.DoneBytes == 0 || paused.DoneBytes >= paused.TotalBytes {
		t.Fatalf("paused = %+v", paused)
	}
	if _, err := os.Stat(ts.home + "/big"); err == nil {
		t.Error("half a file is under the final name")
	}
	if _, err := m.RetryTransfer(t.Context(), paused.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, paused.ID); got.State != TransferSucceeded || got.DoneBytes != int64(len(text)) {
		t.Errorf("resumed = %+v", got)
	}
	if read(t, ts.home+"/big") != text {
		t.Error("the resumed copy differs")
	}
	noParts(t, ts.home)

	_ = os.Remove(ts.home + "/big")
	paused = pause()
	if err := m.CancelTransfer(paused.ID); err != nil {
		t.Fatal(err)
	}
	waitState(t, m, paused.ID, TransferCancelled)
	for range 200 {
		if parts, _ := filepath.Glob(ts.home + "/.nemesis-*"); len(parts) == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	noParts(t, ts.home)
	wantErr(t, m.PauseTransfer(paused.ID), "not running")
}

func TestLocalFiles(t *testing.T) {
	m := testManager(t)
	home, _ := os.UserHomeDir()
	write(t, home+"/a", "hello", 0o644)
	write(t, home+"/dir/x", "", 0o644)
	_ = os.Symlink("dir", home+"/way")
	listing, err := m.ListFiles(t.Context(), "", "")
	if err != nil || listing.Path != filepath.ToSlash(home) || len(listing.Entries) != 3 {
		t.Fatalf("home = %+v, %v", listing, err)
	}
	if way := listing.Entries[2]; !way.ToDir || way.Type != FileTypeLink || way.Target != "dir" {
		t.Errorf("way = %+v", way)
	}
	if err := m.CreateFolder(t.Context(), "", home, "new"); err != nil {
		t.Error(err)
	}
	wantErr(t, m.CreateFolder(t.Context(), "", home, "../out"), "not a valid name")
	wantErr(t, m.RenameFile(t.Context(), "", home, "a", "dir"), "already exists")
	if err := m.RenameFile(t.Context(), "", home, "a", "b"); err != nil || read(t, home+"/b") != "hello" {
		t.Errorf("rename: %v", err)
	}
	// Only names, so nothing outside the temporary home is ever touched.
	wantErr(t, protects(localFiles{}, filepath.Dir(home), filepath.Base(home)), "protected")
	wantErr(t, protects(localFiles{}, "/", "etc"), "protected")

	m.SetReadOnly(true)
	_, err = m.DeleteFiles(t.Context(), "", home, []string{"b"})
	wantErr(t, err, "read-only")
	m.SetReadOnly(false)
	done, err := m.DeleteFiles(t.Context(), "", home, []string{"way", "b"})
	if err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, done.ID); got.State != TransferSucceeded {
		t.Errorf("delete = %+v", got)
	}
	if _, err := os.Stat(home + "/dir/x"); err != nil {
		t.Error("deleting a link deleted what it led to")
	}
}

func TestFTP(t *testing.T) {
	for _, c := range []struct {
		name, protocol string
		setup          func(*ftpServer)
	}{
		{"plain", ProtocolFTP, nil},
		{"few connections", ProtocolFTP, func(s *ftpServer) { s.most = 2 }},
		{"no hidden names", ProtocolFTP, func(s *ftpServer) { s.noHidden = true }},
		{"explicit TLS", ProtocolFTPS, func(s *ftpServer) { s.tls = testCertificate(t) }},
		{"implicit TLS", ProtocolFTPSImplicit, func(s *ftpServer) { s.tls, s.implicit = testCertificate(t), true }},
	} {
		t.Run(c.name, func(t *testing.T) {
			ts := newFTPServer(t, c.setup)
			m := testManager(t)
			login := ftpLogin(t, m, ts, c.protocol)
			if ts.tls != nil {
				link, err := m.OpenFileLink(t.Context(), login, "f7p")
				if err != nil || link.State != LinkCertificate || ts.logins.Load() != 0 {
					t.Fatalf("unknown certificate = %+v, %v, %d logins", link, err, ts.logins.Load())
				}
				login.Certificate = link.Certificate.Fingerprint
			}
			link, _ := m.OpenFileLink(t.Context(), login, "")
			if ts.tls != nil {
				// The password typed before the question about the certificate.
				if link.State != LinkConnected {
					t.Fatalf("after accepting the certificate = %+v", link)
				}
			} else if link.State != StateAuth || link.Needs != NeedsPassword {
				t.Fatalf("the SSH password was tried: %+v", link)
			}
			link, _ = m.OpenFileLink(t.Context(), login, "bad")
			if link.State != StateAuth || strings.Contains(link.Problem, "bad") {
				t.Fatalf("wrong password = %+v", link)
			}
			link = openLink(t, m, login, "f7p")

			from := t.TempDir()
			text := noise(3 << 20)
			write(t, from+"/up/big", text, 0o644)
			write(t, from+"/up/empty", "", 0o644)
			write(t, from+"/up/deep er/ä b.txt", "x", 0o644)
			old := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
			_ = os.Chtimes(from+"/up/big", old, old)
			for i := range 8 {
				write(t, from+"/up/many/"+strings.Repeat("n", i+1), "y", 0o644)
			}
			up := TransferRequest{FromDir: from, Names: []string{"up"}, ToID: link.ID, ToDir: "/"}
			if got := runTransfer(t, m, up); got.State != TransferSucceeded {
				t.Fatalf("upload = %+v", got)
			}
			noParts(t, ts.root+"/up")
			if read(t, ts.root+"/up/big") != text || read(t, ts.root+"/up/deep er/ä b.txt") != "x" || read(t, ts.root+"/up/empty") != "" {
				t.Error("the upload differs")
			}
			if info, _ := os.Stat(ts.root + "/up/big"); !info.ModTime().Equal(old) {
				t.Errorf("time = %v", info.ModTime())
			}
			if taken, err := m.TransferConflicts(t.Context(), up); err != nil || len(taken) != 1 {
				t.Errorf("conflicts = %v, %v", taken, err)
			}
			write(t, from+"/up/big", "short", 0o644)
			one := TransferRequest{FromDir: from + "/up", Names: []string{"big"}, ToID: link.ID, ToDir: "/up"}
			if got := runTransfer(t, m, one); !strings.Contains(got.Error, "already exists") {
				t.Errorf("without an answer = %+v", got)
			}
			one.OnConflict = ConflictReplace
			if got := runTransfer(t, m, one); got.State != TransferSucceeded || read(t, ts.root+"/up/big") != "short" {
				t.Errorf("replace = %+v", got)
			}

			down := t.TempDir()
			if got := runTransfer(t, m, TransferRequest{FromID: link.ID, FromDir: "/", Names: []string{"up"}, ToDir: down}); got.State != TransferSucceeded {
				t.Fatalf("download = %+v", got)
			}
			if read(t, down+"/up/big") != "short" || read(t, down+"/up/deep er/ä b.txt") != "x" || read(t, down+"/up/empty") != "" {
				t.Error("the download differs")
			}

			if err := m.CreateFolder(t.Context(), link.ID, "/", "new"); err != nil {
				t.Error(err)
			}
			wantErr(t, m.RenameFile(t.Context(), link.ID, "/", "new", "up"), "already exists")
			if err := m.RenameFile(t.Context(), link.ID, "/", "new", "neuer"); err != nil {
				t.Error(err)
			}
			write(t, ts.root+"/keep/x", "", 0o644)
			_ = os.Symlink("../keep", ts.root+"/up/way")
			if got := names(t, m, link.ID, "/"); got != "keep neuer up" {
				t.Errorf("files = %q", got)
			}
			listing, _ := m.ListFiles(t.Context(), link.ID, "/up")
			if way := listing.Entries[len(listing.Entries)-1]; way.Type != FileTypeLink || !way.ToDir {
				t.Errorf("way = %+v", way)
			}
			done, err := m.DeleteFiles(t.Context(), link.ID, "/", []string{"up"})
			if err != nil {
				t.Fatal(err)
			}
			if got := ended(t, m, done.ID); got.State != TransferSucceeded {
				t.Errorf("delete = %+v", got)
			}
			if got := names(t, m, link.ID, "/"); got != "keep neuer" {
				t.Errorf("files after deleting = %q", got)
			}
			if _, err := os.Stat(ts.root + "/keep/x"); err != nil {
				t.Error("deleting a link deleted what it led to")
			}
			_, err = m.ReadTextFile(t.Context(), link.ID, "/keep/x")
			wantErr(t, err, "not possible over FTP")
		})
	}
}

func TestFTPResumes(t *testing.T) {
	ts := newFTPServer(t, nil)
	m := testManager(t)
	login := ftpLogin(t, m, ts, ProtocolFTP)
	link := openLink(t, m, login, "f7p")
	from := t.TempDir()
	text := noise(6 << 20)
	write(t, from+"/big", text, 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"big"}, ToID: link.ID, ToDir: "/"}
	ts.budget.Store(3 << 20)
	broken := runTransfer(t, m, r)
	if broken.State != TransferFailed || !strings.Contains(broken.Error, "connection lost") {
		t.Fatalf("broken = %+v", broken)
	}
	parts, _ := filepath.Glob(ts.root + "/.nemesis-*")
	if len(parts) != 1 {
		t.Fatalf("parts = %v", parts)
	}
	openLink(t, m, login, "")
	ts.slow = time.Millisecond
	if _, err := m.RetryTransfer(t.Context(), broken.ID); err != nil {
		t.Fatal(err)
	}
	time.Sleep(30 * time.Millisecond)
	if err := m.PauseTransfer(broken.ID); err != nil {
		t.Fatal(err)
	}
	paused := waitState(t, m, broken.ID, TransferPaused)
	if paused.DoneBytes < 1<<20 {
		t.Errorf("it began again from %d", paused.DoneBytes)
	}
	if _, err := m.RetryTransfer(t.Context(), broken.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, broken.ID); got.State != TransferSucceeded || got.DoneBytes != int64(len(text)) {
		t.Errorf("resumed = %+v", got)
	}
	if read(t, ts.root+"/big") != text {
		t.Error("the resumed upload differs")
	}

	// A download that is paused goes on in the middle, too.
	down := t.TempDir()
	started, err := m.StartTransfer(t.Context(), TransferRequest{FromID: link.ID, FromDir: "/", Names: []string{"big"}, ToDir: down})
	if err != nil {
		t.Fatal(err)
	}
	for m.Transfers()[0].DoneBytes == 0 {
		time.Sleep(time.Millisecond)
	}
	if err := m.PauseTransfer(started.ID); err != nil {
		t.Fatal(err)
	}
	waitState(t, m, started.ID, TransferPaused)
	if _, err := m.RetryTransfer(t.Context(), started.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, started.ID); got.State != TransferSucceeded || read(t, down+"/big") != text {
		t.Errorf("resumed download = %+v", got)
	}

	login.User = "someone"
	if _, err := m.OpenFileLink(t.Context(), login, "f7p"); err != nil {
		t.Fatal(err)
	}
	_, err = m.RetryTransfer(t.Context(), broken.ID)
	if err == nil || !errors.Is(err, errNotConnected) {
		t.Errorf("retry on another account = %v", err)
	}
}

func TestLocalTextFiles(t *testing.T) {
	m := testManager(t)
	file := t.TempDir() + "/a.conf"
	write(t, file, "one", 0o640)
	opened, err := m.ReadTextFile(t.Context(), "", file)
	if err != nil || opened.Text != "one" || opened.Binary {
		t.Fatalf("%+v, %v", opened, err)
	}
	saved, err := m.SaveTextFile(t.Context(), "", file, "two!", opened, false)
	if info, _ := os.Stat(file); err != nil || saved.Size != 4 || read(t, file) != "two!" || info.Mode().Perm() != 0o640 {
		t.Errorf("%+v, %v", saved, err)
	}
	// opened is out of date now.
	_, err = m.SaveTextFile(t.Context(), "", file, "three", opened, false)
	wantErr(t, err, "was changed since you opened it")
	if _, err = m.SaveTextFile(t.Context(), "", file, "three", opened, true); err != nil || read(t, file) != "three" {
		t.Errorf("forced: %v", err)
	}
	write(t, file, "a\x00b", 0o640)
	if got, err := m.ReadTextFile(t.Context(), "", file); err != nil || !got.Binary {
		t.Errorf("%+v, %v", got, err)
	}
	write(t, file, strings.Repeat("x", maxTextFile+1), 0o640)
	_, err = m.ReadTextFile(t.Context(), "", file)
	wantErr(t, err, "larger than 2 MB")
	_, err = m.ReadTextFile(t.Context(), "", filepath.Dir(file))
	wantErr(t, err, "not a regular file")
	_, err = m.ReadTextFile(t.Context(), "", "a.conf")
	wantErr(t, err, "not a full path")
	m.SetReadOnly(true)
	_, err = m.SaveTextFile(t.Context(), "", file, "x", opened, true)
	wantErr(t, err, "read-only")
}
