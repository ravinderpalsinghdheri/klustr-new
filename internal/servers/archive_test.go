package servers

import (
	"archive/tar"
	"archive/zip"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const oddName = "-it's a \"$HOME\" `x`; name.txt"

func archiveTree(t *testing.T, dir string) string {
	t.Helper()
	big := noise(3 << 20)
	write(t, dir+"/site/index.html", "<h1>hi</h1>", 0o644)
	write(t, dir+"/site/bin/run.sh", "#!/bin/sh\n", 0o755)
	write(t, dir+"/site/bin/.env", "x=1", 0o600)
	write(t, dir+"/site/big", big, 0o644)
	write(t, dir+"/"+oddName, "odd", 0o644)
	if err := os.Mkdir(dir+"/site/empty", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../index.html", dir+"/site/bin/link"); err != nil {
		t.Fatal(err)
	}
	return big
}

func checkUnpacked(t *testing.T, dir, big string) {
	t.Helper()
	if read(t, dir+"/site/index.html") != "<h1>hi</h1>" || read(t, dir+"/site/big") != big || read(t, dir+"/"+oddName) != "odd" || read(t, dir+"/site/bin/.env") != "x=1" {
		t.Error("a file came out different")
	}
	if to, err := os.Readlink(dir + "/site/bin/link"); err != nil || to != "../index.html" {
		t.Errorf("link = %q, %v", to, err)
	}
	for name, want := range map[string]fs.FileMode{"site/bin/run.sh": 0o755, "site/bin/.env": 0o600, "site/empty": 0o755 | fs.ModeDir} {
		if info, err := os.Stat(dir + "/" + name); err != nil || info.Mode() != want {
			t.Errorf("%s = %v, %v, want %v", name, info, err, want)
		}
	}
	was, _ := os.Stat(filepath.Dir(dir) + "/site/index.html")
	if is, _ := os.Stat(dir + "/site/index.html"); was != nil && is.ModTime().Sub(was.ModTime()).Abs().Seconds() > 2 {
		t.Errorf("time = %v, want %v", is.ModTime(), was.ModTime())
	}
}

// checkArchives packs and unpacks every type at id, which must reach dir on
// the machine running the tests. note is what a transfer says about the way.
func checkArchives(t *testing.T, m *Manager, id, dir, note string) {
	t.Helper()
	big := archiveTree(t, dir)
	for _, ext := range []string{".zip", ".tar", ".tar.gz"} {
		name := "my site" + ext
		started, err := m.CompressFiles(t.Context(), id, dir, []string{"site", oddName}, dir, name, false)
		if err != nil {
			t.Fatal(err)
		}
		got := ended(t, m, started.ID)
		if got.State != TransferSucceeded || got.TotalBytes < 3<<20 || got.DoneBytes != got.TotalBytes || !strings.Contains(got.Note, note) || (note == "") != (got.Note == "") {
			t.Fatalf("%s: %+v", ext, got)
		}
		_, err = m.CompressFiles(t.Context(), id, dir, []string{"site"}, dir, name, false)
		wantErr(t, err, "already exists")
		_, err = m.CompressFiles(t.Context(), id, dir, []string{"site", name}, dir, name, true)
		wantErr(t, err, "goes into the archive itself")
		write(t, dir+"/old"+ext, "old", 0o644)
		if started, err = m.CompressFiles(t.Context(), id, dir, []string{"site"}, dir, "old"+ext, true); err != nil {
			t.Fatal(err)
		}
		if got := ended(t, m, started.ID); got.State != TransferSucceeded || len(read(t, dir+"/old"+ext)) < 1000 {
			t.Errorf("replacing %s: %+v", ext, got)
		}
		folder := "out" + ext
		if started, err = m.ExtractArchive(t.Context(), id, dir, name, dir, folder); err != nil {
			t.Fatal(err)
		}
		if got = ended(t, m, started.ID); got.State != TransferSucceeded || !strings.Contains(got.Note, note) {
			t.Fatalf("extract %s: %+v", ext, got)
		}
		checkUnpacked(t, dir+"/"+folder, big)
		_, err = m.ExtractArchive(t.Context(), id, dir, name, dir, folder)
		wantErr(t, err, "already exists")
	}
	_, err := m.CompressFiles(t.Context(), id, dir, []string{"site"}, dir+"/site/bin", "a.zip", false)
	wantErr(t, err, "cannot be made inside site")
	_, err = m.CompressFiles(t.Context(), id, dir, []string{"site"}, dir, "a.rar", false)
	wantErr(t, err, "must end in")
	_, err = m.CompressFiles(t.Context(), id, dir, []string{"../site"}, dir, "a.zip", false)
	wantErr(t, err, "not a valid name")

	// Archives that try to get out, and broken ones, leave nothing behind.
	outside := filepath.Join(filepath.Dir(dir), "outside")
	evilTar(t, dir+"/up.tar", tar.Header{Name: "../outside", Typeflag: tar.TypeReg, Mode: 0o644})
	evilTar(t, dir+"/way.tar", tar.Header{Name: "way", Typeflag: tar.TypeSymlink, Linkname: filepath.Dir(dir)}, tar.Header{Name: "way/outside", Typeflag: tar.TypeReg, Mode: 0o644})
	evilZip(t, dir+"/up.zip", "../outside")
	write(t, dir+"/broken.zip", "PK nonsense", 0o644)
	write(t, dir+"/broken.tar.gz", "nonsense", 0o644)
	for i, name := range []string{"up.tar", "way.tar", "up.zip", "broken.zip", "broken.tar.gz"} {
		started, err := m.ExtractArchive(t.Context(), id, dir, name, dir, "evil-"+name)
		if err != nil {
			t.Fatal(err)
		}
		// tar may also take the bad part of a name away.
		if got := ended(t, m, started.ID); i > 1 && (got.State != TransferFailed || got.Error == "") {
			t.Errorf("%s: %+v", name, got)
		}
		if _, err := os.Lstat(outside); err == nil {
			t.Fatalf("%s wrote outside", name)
		}
	}
	noParts(t, dir)
	m.SetReadOnly(true)
	defer m.SetReadOnly(false)
	_, err = m.CompressFiles(t.Context(), id, dir, []string{"site"}, dir, "ro.zip", false)
	wantErr(t, err, "read-only")
}

func evilTar(t *testing.T, p string, all ...tar.Header) {
	t.Helper()
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := tar.NewWriter(f)
	for _, h := range all {
		if err := w.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
	}
	_ = w.Close()
}

func evilZip(t *testing.T, p, name string) {
	t.Helper()
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	out, _ := w.Create(name)
	_, _ = out.Write([]byte("x"))
	_ = w.Close()
}

func workDir(t *testing.T, parent string) string {
	t.Helper()
	dir := filepath.Join(parent, "work")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	dir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestArchives(t *testing.T) {
	t.Run("this computer", func(t *testing.T) {
		checkArchives(t, testManager(t), "", workDir(t, t.TempDir()), "")
	})
	t.Run("on the server", func(t *testing.T) {
		if _, err := exec.LookPath("python3"); err != nil {
			t.Skip(err)
		}
		ts := newTestServer(t)
		m, ids := signedIn(t, ts)
		link := openLink(t, m, FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, "")
		checkArchives(t, m, link.ID, workDir(t, ts.home), "")
	})
	t.Run("a server without commands", func(t *testing.T) {
		ts := newTestServer(t)
		ts.stub(t, "uname", "exit 1")
		m, ids := signedIn(t, ts)
		checkArchives(t, m, ids[0], workDir(t, ts.home), "does not run commands")
	})
	t.Run("FTP", func(t *testing.T) {
		m := testManager(t)
		link := openLink(t, m, ftpLogin(t, m, newFTPServer(t, nil), ProtocolFTP), "f7p")
		_, err := m.CompressFiles(t.Context(), link.ID, "/", []string{"x"}, "/", "x.zip", false)
		wantErr(t, err, "use SFTP")
	})
}

func TestArchiveFailuresCleanUp(t *testing.T) {
	notRoot(t)
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	for _, id := range []string{"", ids[0]} {
		dir := workDir(t, t.TempDir())
		if id != "" {
			dir = workDir(t, ts.home)
		}
		write(t, dir+"/d/secret", "x", 0)
		for _, name := range []string{"a.tar.gz", "a.zip"} {
			started, err := m.CompressFiles(t.Context(), id, dir, []string{"d"}, dir, name, false)
			if err != nil {
				t.Fatal(err)
			}
			if got := ended(t, m, started.ID); got.State != TransferFailed || !strings.Contains(got.Error, "secret") || !strings.Contains(strings.ToLower(got.Error), "permission denied") {
				t.Errorf("%q %s: %+v", id, name, got)
			}
			if _, err := os.Stat(dir + "/" + name); err == nil {
				t.Errorf("%s is there although a file is missing in it", name)
			}
		}
		noParts(t, dir)
	}
}

func TestStopCompression(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	dir := workDir(t, ts.home)
	pids := dir + "/pid"
	// Does not end on its own for a while.
	ts.stub(t, "tar", "echo $$ > '"+pids+"'; echo x; exec sleep 60")
	write(t, dir+"/f", "x", 0o644)
	start := func(id string) Transfer {
		t.Helper()
		_ = os.Remove(pids)
		started, err := m.CompressFiles(t.Context(), id, dir, []string{"f"}, dir, "f.tar", false)
		if err != nil {
			t.Fatal(err)
		}
		eventually(t, "tar runs", func() bool { raw, _ := os.ReadFile(pids); return len(raw) > 1 })
		return started
	}
	stopped := func(what string) {
		t.Helper()
		pid := strings.TrimSpace(read(t, pids))
		eventually(t, what+": tar has ended", func() bool { _, err := os.Stat("/proc/" + pid); return err != nil })
		eventually(t, what+": nothing is left", func() bool { found, _ := filepath.Glob(dir + "/.nemesis*"); return len(found) == 0 })
	}
	started := start(ids[0])
	if err := m.CancelTransfer(started.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, started.ID); got.State != TransferCancelled {
		t.Errorf("cancelled = %+v", got)
	}
	stopped("Cancel")

	link := openLink(t, m, FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, "")
	started = start(link.ID)
	if _, err := m.CloseFileLink(link.ID); err != nil {
		t.Fatal(err)
	}
	if got := ended(t, m, started.ID); got.State != TransferCancelled {
		t.Errorf("after Disconnect = %+v", got)
	}
	stopped("Disconnect")

	// Only the server can clean up after a connection that breaks.
	started = start(ids[0])
	ts.dropAll()
	if got := ended(t, m, started.ID); got.State != TransferFailed {
		t.Errorf("after a break = %+v", got)
	}
	stopped("a lost connection")
}
