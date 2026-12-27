package servers

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func waitEdit(t *testing.T, m *Manager, id, state string) Edit {
	t.Helper()
	for range 1000 {
		for _, e := range m.Edits() {
			if e.ID == id && e.State == state {
				return e
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("edits = %+v, want one %s", m.Edits(), state)
	return Edit{}
}

func editing(t *testing.T) (*testServer, *Manager, FileLogin, FileLink, string) {
	t.Helper()
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	m.editEvery, m.linkRetry = 10*time.Millisecond, 10*time.Millisecond
	login := FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}
	file := ts.home + "/app.conf"
	write(t, file, "one", 0o640)
	return ts, m, login, openLink(t, m, login, ""), file
}

func openEdit(t *testing.T, m *Manager, link FileLink, file string) Edit {
	t.Helper()
	e, err := m.OpenEdit(t.Context(), link.ID, file, "code", "Code", false)
	if err != nil || e.State != EditSynced {
		t.Fatalf("%+v, %v", e, err)
	}
	return e
}

func TestEditUploadsWhatIsSaved(t *testing.T) {
	_, m, _, link, file := editing(t)
	events := make(chan Edit, 200)
	m.SetEditCallback(func(e Edit) { events <- e })
	e := openEdit(t, m, link, file)
	if filepath.Base(e.Local) != "app.conf" || read(t, e.Local) != "one" || e.Server != "web" {
		t.Fatalf("%+v", e)
	}
	for p, want := range map[string]os.FileMode{e.Local: 0o600, filepath.Dir(e.Local): 0o700, m.editsDir: 0o700} {
		if info, _ := os.Stat(p); info.Mode().Perm() != want {
			t.Errorf("%s is %v", p, info.Mode())
		}
	}
	if again := openEdit(t, m, link, file); again.ID != e.ID || len(m.Edits()) != 1 {
		t.Error("the same file was opened twice")
	}
	// Written again without a change: nothing is uploaded.
	before, _ := os.Stat(file)
	write(t, e.Local, "one", 0o600)
	time.Sleep(100 * time.Millisecond)
	if after, _ := os.Stat(file); !after.ModTime().Equal(before.ModTime()) {
		t.Error("an unchanged file was uploaded")
	}
	write(t, e.Local, "two\n", 0o600)
	waitEdit(t, m, e.ID, EditSynced)
	for range 400 {
		if read(t, file) == "two\n" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	got := waitEdit(t, m, e.ID, EditSynced)
	info, _ := os.Stat(file)
	if read(t, file) != "two\n" || info.Mode().Perm() != 0o640 || got.LastSaved == "" || got.LastSynced == "" {
		t.Errorf("%q %v %+v", read(t, file), info.Mode(), got)
	}
	// As editors do that write a new file and move it into place.
	write(t, e.Local+"~", "three", 0o600)
	if err := os.Rename(e.Local+"~", e.Local); err != nil {
		t.Fatal(err)
	}
	for range 400 {
		if read(t, file) == "three" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	waitEdit(t, m, e.ID, EditSynced)
	if read(t, file) != "three" || m.PendingEdits() != 0 {
		t.Errorf("%q", read(t, file))
	}
	var states []string
	for len(events) > 0 {
		if s := (<-events).State; len(states) == 0 || states[len(states)-1] != s {
			states = append(states, s)
		}
	}
	if got := strings.Join(states, " "); got != "synced changed uploading synced changed uploading synced" {
		t.Errorf("states = %s", got)
	}
	// Nobody touched the copy, so a newer file on the server simply comes along.
	write(t, file, "newer", 0o640)
	_ = os.Chtimes(file, time.Now(), time.Now().Add(time.Minute))
	if openEdit(t, m, link, file); read(t, e.Local) != "newer" {
		t.Errorf("copy = %q", read(t, e.Local))
	}
	if err := m.CloseEdit(e.ID); err != nil || len(m.Edits()) != 0 {
		t.Error(err)
	}
	if left, _ := os.ReadDir(m.editsDir); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestEditConflict(t *testing.T) {
	_, m, _, link, file := editing(t)
	e := openEdit(t, m, link, file)
	// Same size and maybe the same second: only the content tells.
	write(t, file, "ONE", 0o640)
	write(t, e.Local, "mine", 0o600)
	waitEdit(t, m, e.ID, EditConflict)
	write(t, e.Local, "mine 2", 0o600)
	time.Sleep(100 * time.Millisecond)
	if waitEdit(t, m, e.ID, EditConflict); read(t, file) != "ONE" {
		t.Fatalf("overwritten: %q", read(t, file))
	}
	if left := m.FlushEdits(t.Context(), nil); len(left) != 1 || read(t, file) != "ONE" {
		t.Errorf("%+v", left)
	}
	// Newer than what the user agreed to replace.
	write(t, file, "OTHER", 0o640)
	if err := m.ReplaceWithEdit(e.ID); err != nil {
		t.Fatal(err)
	}
	time.Sleep(150 * time.Millisecond)
	if waitEdit(t, m, e.ID, EditConflict); read(t, file) != "OTHER" {
		t.Fatalf("overwritten: %q", read(t, file))
	}
	_ = m.ReplaceWithEdit(e.ID)
	if waitEdit(t, m, e.ID, EditSynced); read(t, file) != "mine 2" {
		t.Errorf("%q", read(t, file))
	}

	// Deleted there: asked as well, then made again.
	_ = os.Remove(file)
	write(t, e.Local, "again", 0o600)
	if got := waitEdit(t, m, e.ID, EditConflict); !strings.Contains(got.Problem, "no longer there") {
		t.Errorf("%+v", got)
	}
	_ = m.ReplaceWithEdit(e.ID)
	if waitEdit(t, m, e.ID, EditSynced); read(t, file) != "again" {
		t.Errorf("%q", read(t, file))
	}

	write(t, file, "theirs", 0o640)
	write(t, e.Local, "ours", 0o600)
	waitEdit(t, m, e.ID, EditConflict)
	keep := t.TempDir()
	write(t, keep+"/app.conf", "taken", 0o600)
	if to, err := m.KeepEdit(e.ID, keep); err != nil || filepath.Base(to) != "app (2).conf" || read(t, to) != "ours" || read(t, file) != "theirs" {
		t.Errorf("%s, %v", to, err)
	}
	if read(t, keep+"/app.conf") != "taken" || len(m.Edits()) != 0 {
		t.Error("kept in the wrong place")
	}
}

func TestEditWithoutAConnection(t *testing.T) {
	ts, m, login, link, file := editing(t)
	e := openEdit(t, m, link, file)
	if _, err := m.CloseFileLink(link.ID); err != nil {
		t.Fatal(err)
	}
	write(t, e.Local, "offline", 0o600)
	waitEdit(t, m, e.ID, EditDisconnected)
	if read(t, file) != "one" || m.PendingEdits() != 1 {
		t.Error("not pending")
	}
	openLink(t, m, login, "")
	if waitEdit(t, m, e.ID, EditSynced); read(t, file) != "offline" {
		t.Errorf("%q", read(t, file))
	}

	// The connection breaks in the middle: half a file on the server is our own
	// doing and no conflict.
	// More than the test server has in its buffers when it breaks.
	big := strings.Repeat("0123456789abcdef", 8<<20/16)
	ts.budget.Store(2 << 20)
	write(t, e.Local, big, 0o600)
	waitEdit(t, m, e.ID, EditDisconnected)
	if got := read(t, file); got == big || got == "offline" {
		t.Fatalf("the test did not break the upload, %d bytes", len(got))
	}
	ts.budget.Store(0)
	openLink(t, m, login, "")
	if waitEdit(t, m, e.ID, EditSynced); read(t, file) != big {
		t.Errorf("%d bytes", len(read(t, file)))
	}

	m.SetReadOnly(true)
	write(t, e.Local, "locked", 0o600)
	if got := waitEdit(t, m, e.ID, EditFailed); !strings.Contains(got.Problem, "read-only") {
		t.Errorf("%+v", got)
	}
	m.SetReadOnly(false)
	_ = os.Chmod(file, 0o400)
	if os.Getuid() != 0 {
		_ = m.UploadEdit(e.ID)
		for range 400 {
			if strings.Contains(m.Edits()[0].Problem, "ermission") {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		if got := waitEdit(t, m, e.ID, EditFailed); !strings.Contains(got.Problem, "ermission") {
			t.Errorf("%+v", got)
		}
	}
	_ = os.Chmod(file, 0o600)
	_ = m.UploadEdit(e.ID)
	if waitEdit(t, m, e.ID, EditSynced); read(t, file) != "locked" {
		t.Errorf("%q", read(t, file))
	}
}

func TestEditsAreFoundAgain(t *testing.T) {
	ts, m, login, link, file := editing(t)
	write(t, ts.home+"/same", "same", 0o600)
	e, same := openEdit(t, m, link, file), openEdit(t, m, link, ts.home+"/same")
	_, _ = m.CloseFileLink(link.ID)
	write(t, e.Local, "late", 0o600)
	waitEdit(t, m, e.ID, EditDisconnected)
	m.stopEdits()

	next := newManagerAt(m.dir)
	next.editEvery = 10 * time.Millisecond
	t.Cleanup(next.Shutdown)
	next.AdoptEdits()
	if all := next.Edits(); len(all) != 1 || all[0].ID != e.ID || !all[0].Left || all[0].State != EditChanged {
		t.Fatalf("%+v", all)
	}
	if _, err := os.Stat(same.Local); !errors.Is(err, os.ErrNotExist) {
		t.Error("a copy without changes was kept")
	}
	// Taken over by one run, it is not taken by another.
	third := newManagerAt(m.dir)
	t.Cleanup(third.Shutdown)
	if third.AdoptEdits(); len(third.Edits()) != 0 {
		t.Error("taken twice")
	}
	openLink(t, next, login, ts.password)
	time.Sleep(100 * time.Millisecond)
	if read(t, file) != "one" {
		t.Error("uploaded without being asked")
	}
	_ = next.UploadEdit(e.ID)
	if waitEdit(t, next, e.ID, EditSynced); read(t, file) != "late" {
		t.Errorf("%q", read(t, file))
	}
}

func TestEditRefuses(t *testing.T) {
	ts, m, _, link, file := editing(t)
	write(t, ts.home+"/big", strings.Repeat("x", maxEditUnasked+1), 0o600)
	for _, c := range []struct{ link, file, want string }{
		{"ftp:x", file, "only possible over SFTP"},
		{link.ID, "app.conf", "not a full path"},
		{link.ID, ts.home + "/..", "not a valid name"},
		{link.ID, ts.home, "not a regular file"},
		{link.ID, file + "x", "no such file"},
		{link.ID, ts.home + "/big", "larger than 20 MB"},
	} {
		_, err := m.OpenEdit(t.Context(), c.link, c.file, "", "", false)
		wantErr(t, err, c.want)
	}
	if left, _ := os.ReadDir(m.editsDir); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
	if e, err := m.OpenEdit(t.Context(), link.ID, ts.home+"/big", "", "", true); err != nil || e.State != EditSynced {
		t.Error(err)
	}
}
