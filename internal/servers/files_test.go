package servers

import (
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/pkg/sftp"
)

// The test server serves the real file system of the machine running the
// tests. Whatever changes or deletes files here stays inside its temporary
// home; never point such a call anywhere else, not even to see it refused.

// signedIn returns a manager with a live connection to each server.
func signedIn(t *testing.T, all ...*testServer) (*Manager, []string) {
	t.Helper()
	m, first := connected(t, all[0])
	ids := []string{first}
	for i, ts := range all[1:] {
		s := addServer(t, m, ts, Server{Name: "other" + string(rune('a'+i)), User: "me", Auth: AuthPassword}, ts.password)
		st, _ := m.Check(t.Context(), s.ID, false)
		if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, s.ID)
	}
	for _, id := range ids {
		wantState(t, m, id, StateOnline)
	}
	return m, ids
}

func write(t *testing.T, p, text string, mode fs.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, p string) string {
	t.Helper()
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func wantErr(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("error %v, want one about %q", err, want)
	}
}

func notRoot(t *testing.T) {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root may do everything")
	}
}

func TestListFiles(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	id := ids[0]
	write(t, ts.home+"/a.sh", "hello", 0o750)
	write(t, ts.home+"/dir/x", "", 0o644)
	if err := os.Chmod(ts.home+"/dir", 0o755|fs.ModeSticky); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink("dir", ts.home+"/way")
	_ = os.Symlink("nowhere", ts.home+"/broken")
	listing, err := m.ListFiles(t.Context(), id, "")
	if err != nil || listing.Path != ts.home {
		t.Fatalf("home = %q, %v; want %q", listing.Path, err, ts.home)
	}
	got := map[string]FileEntry{}
	for _, e := range listing.Entries {
		got[e.Name] = e
	}
	if e := got["a.sh"]; e.Type != FileTypeFile || e.Size != 5 || e.Mode != "-rwxr-x---" || e.Perm != 0o750 || e.Modified == "" {
		t.Errorf("a.sh = %+v", e)
	}
	if e := got["dir"]; e.Type != FileTypeDir || e.Mode != "drwxr-xr-t" || e.Perm != 0o1755 {
		t.Errorf("dir = %+v", e)
	}
	if e := got["way"]; e.Type != FileTypeLink || !e.ToDir || e.Target != "dir" {
		t.Errorf("way = %+v", e)
	}
	if e := got["broken"]; e.Type != FileTypeLink || e.ToDir {
		t.Errorf("broken = %+v", e)
	}
	_, err = m.ListFiles(t.Context(), id, ts.home+"/none")
	wantErr(t, err, "no such file or directory")
	_, err = m.ListFiles(t.Context(), id, "etc")
	wantErr(t, err, "full path")
	notRoot(t)
	write(t, ts.home+"/shut/x", "", 0o644)
	_ = os.Chmod(ts.home+"/shut", 0)
	_, err = m.ListFiles(t.Context(), id, ts.home+"/shut")
	_ = os.Chmod(ts.home+"/shut", 0o700)
	wantErr(t, err, "permission denied")
}

func TestModeString(t *testing.T) {
	for perm, want := range map[uint32]string{0o644: "-rw-r--r--", 0o4755: "-rwsr-xr-x", 0o2644: "-rw-r-Sr--", 0o1777: "-rwxrwxrwt"} {
		if got := modeString(fileMode(perm)); got != want || unixPerm(fileMode(perm)) != perm {
			t.Errorf("%o = %s, want %s", perm, got, want)
		}
	}
}

func TestFilesNeedAConnection(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	if _, err := m.ListFiles(t.Context(), ids[0], ""); err != nil {
		t.Fatal(err)
	}
	if err := m.Disconnect(ids[0]); err != nil {
		t.Fatal(err)
	}
	logins := ts.loginCount()
	_, err := m.ListFiles(t.Context(), ids[0], "")
	wantErr(t, err, "not connected")
	if ts.loginCount() != logins {
		t.Error("browsing signed in by itself")
	}
	// And it works again over the next connection.
	if st, _ := m.Check(t.Context(), ids[0], true); st.State != StateOnline {
		t.Fatalf("state %s", st.State)
	}
	if _, err := m.ListFiles(t.Context(), ids[0], ""); err != nil {
		t.Error(err)
	}
}

func TestChangingFiles(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	ctx, id, dir := t.Context(), ids[0], ts.home
	for _, step := range []func() error{
		func() error { return m.CreateFolder(ctx, id, dir, "new") },
		func() error { return m.CreateFile(ctx, id, dir, "f.txt") },
		func() error { return m.RenameFile(ctx, id, dir, "f.txt", "g.txt") },
		func() error { return m.SetFileMode(ctx, id, dir, []string{"g.txt", "new"}, 0o750) },
	} {
		if err := step(); err != nil {
			t.Fatal(err)
		}
	}
	if info, err := os.Stat(dir + "/g.txt"); err != nil || info.Mode() != 0o750 {
		t.Errorf("g.txt: %v, %v", info, err)
	}
	wantErr(t, m.CreateFolder(ctx, id, dir, "g.txt"), "already exists")
	wantErr(t, m.CreateFile(ctx, id, dir, "new"), "already exists")
	wantErr(t, m.RenameFile(ctx, id, dir, "g.txt", "new"), "already exists")
	for _, name := range []string{"", "..", "a/b"} {
		wantErr(t, m.CreateFile(ctx, id, dir, name), "not a valid name")
		wantErr(t, m.RenameFile(ctx, id, dir, "g.txt", name), "not a valid name")
		_, err := childOf(dir, name)
		wantErr(t, err, "not a valid name")
	}
	// A link must not change the mode of what it points to.
	_ = os.Symlink("g.txt", dir+"/l")
	wantErr(t, m.SetFileMode(ctx, id, dir, []string{"l"}, 0o777), "link")

	m.SetReadOnly(true)
	_, deleting := m.DeleteFiles(ctx, id, dir, []string{"g.txt"})
	_, saving := m.SaveTextFile(ctx, id, dir+"/g.txt", "x", TextFile{}, true)
	_, copying := m.StartTransfer(ctx, TransferRequest{FromID: id, FromDir: dir, Names: []string{"g.txt"}, ToID: id, ToDir: dir + "/new"})
	for _, err := range []error{
		m.CreateFolder(ctx, id, dir, "y"), m.CreateFile(ctx, id, dir, "y"), m.RenameFile(ctx, id, dir, "g.txt", "y"),
		m.SetFileMode(ctx, id, dir, []string{"g.txt"}, 0), deleting, saving, copying,
	} {
		wantErr(t, err, "read-only")
	}
}

// Only the check is called for system folders: it looks names up and changes
// nothing.
func TestProtectedFolders(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	_ = os.Symlink("/", ts.home+"/root")
	files, err := m.browser(t.Context(), ids[0])
	if err != nil {
		t.Fatal(err)
	}
	check := func(c *sftp.Client, dir, name string) error { return checkRemovable(c, dir, name) }
	wantErr(t, check(files, "/", "etc"), "protected")
	wantErr(t, check(files, "/var", "log"), "protected")
	wantErr(t, check(files, ts.home+"/root", "usr"), "protected")
	wantErr(t, check(files, filepath.Dir(ts.home), filepath.Base(ts.home)), "protected")
	if err := check(files, ts.home, "etc"); err != nil {
		t.Error(err)
	}
	// The home here is a temporary folder, so this can go through the front door.
	_, err = m.DeleteFiles(t.Context(), ids[0], filepath.Dir(ts.home), []string{filepath.Base(ts.home)})
	wantErr(t, err, "protected")
	wantErr(t, m.RenameFile(t.Context(), ids[0], filepath.Dir(ts.home), filepath.Base(ts.home), "x"), "protected")
}

func TestEditingAFile(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	ctx, id, file := t.Context(), ids[0], ts.home+"/conf"
	write(t, file, "one\r\nдва", 0o640)
	opened, err := m.ReadTextFile(ctx, id, file)
	if err != nil || opened.Text != "one\r\nдва" {
		t.Fatalf("%+v, %v", opened, err)
	}
	saved, err := m.SaveTextFile(ctx, id, file, "two", opened, false)
	if err != nil || read(t, file) != "two" {
		t.Fatalf("saved %+v, %v", saved, err)
	}
	if info, _ := os.Stat(file); info.Mode() != 0o640 {
		t.Errorf("mode became %v", info.Mode())
	}
	write(t, file, "someone else", 0o640)
	_, err = m.SaveTextFile(ctx, id, file, "mine", saved, false)
	wantErr(t, err, "changed on the server")
	if read(t, file) != "someone else" {
		t.Error("overwrote the other change")
	}
	if _, err = m.SaveTextFile(ctx, id, file, "mine", saved, true); err != nil || read(t, file) != "mine" {
		t.Errorf("forced: %v", err)
	}
	write(t, file, "a\x00b", 0o640)
	if got, err := m.ReadTextFile(ctx, id, file); err != nil || !got.Binary || got.Text != "" {
		t.Errorf("binary: %+v, %v", got, err)
	}
	if raw, err := m.ReadImageFile(ctx, id, file); err != nil || string(raw) != "a\x00b" {
		t.Errorf("image: %q, %v", raw, err)
	}
	write(t, file, strings.Repeat("x", maxTextFile+1), 0o640)
	_, err = m.ReadTextFile(ctx, id, file)
	wantErr(t, err, "larger than")
	_, err = m.ReadTextFile(ctx, id, ts.home)
	wantErr(t, err, "regular file")
}

func ended(t *testing.T, m *Manager, id string) Transfer {
	t.Helper()
	tr, err := m.findTransfer(id)
	if err != nil {
		t.Fatal(err)
	}
	tr.mu.Lock()
	done := tr.ended
	tr.mu.Unlock()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("the transfer never ended")
	}
	return tr.snapshot()
}

func runTransfer(t *testing.T, m *Manager, r TransferRequest) Transfer {
	t.Helper()
	tr, err := m.StartTransfer(t.Context(), r)
	if err != nil {
		t.Fatal(err)
	}
	return ended(t, m, tr.ID)
}

func noParts(t *testing.T, dir string) {
	t.Helper()
	_ = filepath.WalkDir(dir, func(p string, _ fs.DirEntry, _ error) error {
		if strings.HasSuffix(p, ".part") {
			t.Errorf("left behind: %s", p)
		}
		return nil
	})
}

func noise(n int) string {
	raw := make([]byte, n)
	r := rand.New(rand.NewPCG(1, 2))
	for i := range raw {
		raw[i] = byte(r.Uint32())
	}
	return string(raw)
}

func TestCopyBetweenServers(t *testing.T) {
	a, b := newTestServer(t), newTestServer(t)
	m, ids := signedIn(t, a, b)
	big := noise(5<<20 + 17)
	write(t, a.home+"/tree/big", big, 0o640)
	write(t, a.home+"/tree/deep/run.sh", "#!/bin/sh", 0o755)
	write(t, a.home+"/tree/empty", "", 0o600)
	_ = os.Symlink("deep/run.sh", a.home+"/tree/link")
	then := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, p := range []string{"/tree/big", "/tree/deep"} {
		if err := os.Chtimes(a.home+p, then, then); err != nil {
			t.Fatal(err)
		}
	}
	// The mode of a folder must not get in the way of filling it.
	_ = os.Chmod(a.home+"/tree/deep", 0o555)
	t.Cleanup(func() {
		_ = os.Chmod(a.home+"/tree/deep", 0o755)
		_ = os.Chmod(b.home+"/tree/deep", 0o755)
	})
	req := TransferRequest{FromID: ids[0], FromDir: a.home, Names: []string{"tree"}, ToID: ids[1], ToDir: b.home}
	got := runTransfer(t, m, req)
	if got.State != TransferSucceeded || got.DoneItems != 6 || got.TotalItems != 6 || got.DoneBytes != got.TotalBytes || got.TotalBytes != int64(len(big)+9) {
		t.Fatalf("%+v", got)
	}
	if read(t, b.home+"/tree/big") != big || read(t, b.home+"/tree/deep/run.sh") != "#!/bin/sh" || read(t, b.home+"/tree/empty") != "" {
		t.Error("the content differs")
	}
	if to, _ := os.Readlink(b.home + "/tree/link"); to != "deep/run.sh" {
		t.Errorf("link to %q", to)
	}
	for p, mode := range map[string]fs.FileMode{"/tree/big": 0o640, "/tree/deep": 0o555 | fs.ModeDir, "/tree/empty": 0o600} {
		if info, err := os.Stat(b.home + p); err != nil || info.Mode() != mode {
			t.Errorf("%s: %v, %v; want %v", p, info, err, mode)
		}
	}
	for _, p := range []string{"/tree/big", "/tree/deep"} {
		if info, _ := os.Stat(b.home + p); !info.ModTime().Equal(then) {
			t.Errorf("%s is from %v", p, info.ModTime())
		}
	}
	noParts(t, b.home)
	_ = os.Chmod(b.home+"/tree/deep", 0o755)

	names, err := m.TransferConflicts(t.Context(), req)
	if err != nil || len(names) != 1 || names[0] != "tree" {
		t.Errorf("conflicts %v, %v", names, err)
	}
	write(t, a.home+"/tree/big", "new", 0o640)
	write(t, a.home+"/tree/more", "more", 0o640)
	// Nobody agreed to overwrite anything.
	if got = runTransfer(t, m, req); got.State != TransferFailed || !strings.Contains(got.Error, "already exists") || read(t, b.home+"/tree/big") != big {
		t.Errorf("without an answer: %+v", got)
	}
	if read(t, b.home+"/tree/more") != "more" {
		t.Error("one conflict stopped the other files")
	}
	req.OnConflict = ConflictSkip
	if got = runTransfer(t, m, req); got.State != TransferSucceeded || got.SkippedItems != 5 || read(t, b.home+"/tree/big") != big {
		t.Errorf("skip: %+v", got)
	}
	req.OnConflict = ConflictReplace
	if got = runTransfer(t, m, req); got.State != TransferSucceeded || read(t, b.home+"/tree/big") != "new" {
		t.Errorf("replace: %+v", got)
	}
	noParts(t, b.home)
}

func TestCopyRefusals(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	write(t, ts.home+"/d/in/f", "x", 0o600)
	_ = os.Symlink("d/in", ts.home+"/alias")
	for to, want := range map[string]string{ts.home: "same folder", ts.home + "/d": "into itself", ts.home + "/alias": "into itself"} {
		_, err := m.StartTransfer(t.Context(), TransferRequest{FromID: ids[0], FromDir: ts.home, Names: []string{"d"}, ToID: ids[0], ToDir: to})
		wantErr(t, err, want)
	}
	// Elsewhere on the same server is fine.
	write(t, ts.home+"/e/f", "", 0o600)
	if got := runTransfer(t, m, TransferRequest{FromID: ids[0], FromDir: ts.home, Names: []string{"d"}, ToID: ids[0], ToDir: ts.home + "/e"}); got.State != TransferSucceeded {
		t.Errorf("%+v", got)
	}
}

func TestOneDeniedFileDoesNotStopTheRest(t *testing.T) {
	notRoot(t)
	a, b := newTestServer(t), newTestServer(t)
	m, ids := signedIn(t, a, b)
	write(t, a.home+"/d/open", "ok", 0o600)
	write(t, a.home+"/d/secret", "no", 0)
	write(t, a.home+"/d/shut/x", "x", 0o600)
	_ = os.Chmod(a.home+"/d/shut", 0)
	t.Cleanup(func() { _ = os.Chmod(a.home+"/d/shut", 0o700) })
	got := runTransfer(t, m, TransferRequest{FromID: ids[0], FromDir: a.home, Names: []string{"d"}, ToID: ids[1], ToDir: b.home})
	if got.State != TransferFailed || !strings.Contains(got.Error, "2 items failed") || len(got.Problems) != 2 || read(t, b.home+"/d/open") != "ok" {
		t.Fatalf("%+v", got)
	}
	has(t, strings.Join(got.Problems, "\n"), "d/secret: permission denied")
	noParts(t, b.home)
	_ = os.Chmod(a.home+"/d/secret", 0o600)
	_ = os.Chmod(a.home+"/d/shut", 0o700)
	// The retry does the rest, and does not trip over what is already there.
	if _, err := m.RetryTransfer(t.Context(), got.ID); err != nil {
		t.Fatal(err)
	}
	if got = ended(t, m, got.ID); got.State != TransferSucceeded || got.DoneBytes != got.TotalBytes || got.DoneItems != got.TotalItems {
		t.Fatalf("retry: %+v", got)
	}
	if read(t, b.home+"/d/secret") != "no" || read(t, b.home+"/d/shut/x") != "x" {
		t.Error("the retry missed something")
	}
}

func TestInterruptedCopyResumes(t *testing.T) {
	a, b := newTestServer(t), newTestServer(t)
	m, ids := signedIn(t, a, b)
	big := noise(12 << 20)
	write(t, a.home+"/big", big, 0o600)
	write(t, b.home+"/big", "old", 0o600)
	b.budget.Store(6 << 20)
	got := runTransfer(t, m, TransferRequest{FromID: ids[0], FromDir: a.home, Names: []string{"big"}, ToID: ids[1], ToDir: b.home, OnConflict: ConflictReplace})
	if got.State != TransferFailed || got.Error != "connection lost" || got.DoneBytes == 0 {
		t.Fatalf("%+v", got)
	}
	if read(t, b.home+"/big") != "old" {
		t.Error("the interrupted copy damaged the file it was to replace")
	}
	wantState(t, m, ids[1], StateOnline)
	// Only the rest fits into this.
	b.budget.Store(int64(len(big)) - got.DoneBytes + 1<<20)
	if _, err := m.RetryTransfer(t.Context(), got.ID); err != nil {
		t.Fatal(err)
	}
	if got = ended(t, m, got.ID); got.State != TransferSucceeded || got.DoneBytes != int64(len(big)) {
		t.Fatalf("retry: %+v", got)
	}
	if read(t, b.home+"/big") != big {
		t.Error("the resumed file differs")
	}
	noParts(t, b.home)
}

func TestCancelledCopyCleansUp(t *testing.T) {
	a, b := newTestServer(t), newTestServer(t)
	m, ids := signedIn(t, a, b)
	write(t, a.home+"/big", strings.Repeat("x", 128<<20), 0o600)
	tr, err := m.StartTransfer(t.Context(), TransferRequest{FromID: ids[0], FromDir: a.home, Names: []string{"big"}, ToID: ids[1], ToDir: b.home})
	if err != nil {
		t.Fatal(err)
	}
	job, _ := m.findTransfer(tr.ID)
	for job.snapshot().DoneBytes == 0 && job.active() {
		time.Sleep(time.Millisecond)
	}
	wantErr(t, m.Disconnect(ids[0]), "still running")
	wantErr(t, m.RemoveTransfer(tr.ID), "still running")
	if err := m.CancelTransfer(tr.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, tr.ID); got.State != TransferCancelled || got.DoneBytes != 0 {
		t.Errorf("%+v", got)
	}
	noParts(t, b.home)
	if _, err := os.Stat(b.home + "/big"); err == nil {
		t.Error("a cancelled copy left the file")
	}
	if err := m.RemoveTransfer(tr.ID); err != nil || len(m.Transfers()) != 0 {
		t.Errorf("remove: %v", err)
	}
}

func TestUploadAndDownload(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	up, down := t.TempDir(), t.TempDir()
	write(t, up+"/d/run", "go", 0o755)
	if got := runTransfer(t, m, TransferRequest{FromDir: up, Names: []string{"d"}, ToID: ids[0], ToDir: ts.home}); got.State != TransferSucceeded || got.FromName != "This computer" {
		t.Fatalf("%+v", got)
	}
	// A link out of the folder must not carry a download with it.
	outside := t.TempDir()
	_ = os.Symlink(outside, down+"/d")
	req := TransferRequest{FromID: ids[0], FromDir: ts.home, Names: []string{"d"}, ToDir: down, OnConflict: ConflictReplace}
	if got := runTransfer(t, m, req); got.State != TransferFailed {
		t.Errorf("%+v", got)
	}
	if files, _ := os.ReadDir(outside); len(files) > 0 {
		t.Errorf("wrote outside the folder: %v", files)
	}
	_ = os.Remove(down + "/d")
	if got := runTransfer(t, m, req); got.State != TransferSucceeded {
		t.Fatalf("%+v", got)
	}
	if info, err := os.Stat(down + "/d/run"); err != nil || info.Mode() != 0o755 || read(t, down+"/d/run") != "go" {
		t.Errorf("%v, %v", info, err)
	}
	noParts(t, down)
}

func TestDeleteFiles(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	write(t, ts.home+"/keep/me", "x", 0o600)
	for _, name := range []string{"a", "b", "c/d", ".hidden"} {
		write(t, ts.home+"/gone/"+name, "x", 0o600)
	}
	_ = os.Symlink("../keep", ts.home+"/gone/link")
	tr, err := m.DeleteFiles(t.Context(), ids[0], ts.home, []string{"gone"})
	if err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, tr.ID); got.State != TransferSucceeded || got.DoneItems != 7 {
		t.Errorf("%+v", got)
	}
	if _, err := os.Lstat(ts.home + "/gone"); err == nil || read(t, ts.home+"/keep/me") != "x" {
		t.Error("deleted too little, or followed the link")
	}
	notRoot(t)
	write(t, ts.home+"/stuck/in/f", "x", 0o600)
	write(t, ts.home+"/stuck/free", "x", 0o600)
	_ = os.Chmod(ts.home+"/stuck/in", 0o500)
	t.Cleanup(func() { _ = os.Chmod(ts.home+"/stuck/in", 0o700) })
	if tr, err = m.DeleteFiles(t.Context(), ids[0], ts.home, []string{"stuck"}); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, tr.ID); got.State != TransferFailed || got.Error != "stuck/in/f: permission denied" {
		t.Errorf("%+v", got)
	}
}

func TestBusyConnectionIsNotDead(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	client, c, err := m.liveClient(ids[0])
	if err != nil {
		t.Fatal(err)
	}
	if c.traffic().Load() == 0 {
		t.Fatal("what the server sends is not counted")
	}
	if !alive(client, c.traffic(), time.Second) {
		t.Error("a healthy connection counts as dead")
	}
}

func TestListingAFileSaysSo(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	write(t, ts.home+"/f", "x", 0o644)
	for _, id := range []string{"", ids[0]} {
		_, err := m.ListFiles(t.Context(), id, ts.home+"/f")
		wantErr(t, err, "this is a file, not a folder")
		_, err = m.ListFiles(t.Context(), id, ts.home+"/gone")
		wantErr(t, err, "no such file or directory")
		_, err = m.ListFiles(t.Context(), id, "home/x")
		wantErr(t, err, "not a full path")
	}
}

func TestListFolders(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	for _, d := range []string{"b two", ".hid", "a"} {
		if err := os.Mkdir(ts.home+"/"+d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(t, ts.home+"/file", "x", 0o644)
	_ = os.Symlink("a", ts.home+"/way")
	_ = os.Symlink("file", ts.home+"/tofile")
	for _, id := range []string{"", ids[0]} {
		got, err := m.ListFolders(t.Context(), id, ts.home)
		if want := []string{".hid", "a", "b two", "way"}; err != nil || !slices.Equal(got.Names, want) || got.More {
			t.Errorf("%q: %+v, %v", id, got, err)
		}
		_, err = m.ListFolders(t.Context(), id, ts.home+"/gone")
		wantErr(t, err, "no such file")
	}
}

func TestArchiveNeedsAWritableFolder(t *testing.T) {
	notRoot(t)
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	write(t, ts.home+"/f", "x", 0o644)
	shut := ts.home + "/shut"
	if err := os.Mkdir(shut, 0o555); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", ids[0]} {
		_, err := m.CompressFiles(t.Context(), id, ts.home, []string{"f"}, shut, "a.zip", false)
		wantErr(t, err, "cannot write in "+shut+": permission denied")
		_, err = m.CompressFiles(t.Context(), id, ts.home, []string{"f"}, ts.home+"/gone", "a.zip", false)
		wantErr(t, err, "no such file")
	}
	if all := m.Transfers(); len(all) != 0 {
		t.Errorf("started all the same: %+v", all)
	}
}
