package servers

import (
	"maps"
	"net"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// hiddenTree writes a folder with 5 hidden items: .env, .git with two items in
// it, and sub/.keep.
func hiddenTree(t *testing.T, dir string) {
	t.Helper()
	write(t, dir+"/tree/a", "a", 0o644)
	write(t, dir+"/tree/.env", "secret", 0o600)
	write(t, dir+"/tree/.git/objects/pack", "p", 0o644)
	write(t, dir+"/tree/sub/.keep", "", 0o644)
	write(t, dir+"/.profile", "p", 0o644)
}

func tree(t *testing.T, dir string) string {
	t.Helper()
	var all []string
	err := filepath.WalkDir(dir, func(p string, _ os.DirEntry, err error) error {
		rel, _ := filepath.Rel(dir, p)
		all = append(all, filepath.ToSlash(rel))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(all, " ")
}

func checkHidden(t *testing.T, m *Manager, id, dir string) {
	t.Helper()
	listing, err := m.ListFiles(t.Context(), id, dir)
	if err != nil {
		t.Fatal(err)
	}
	hidden := map[string]bool{}
	for _, e := range listing.Entries {
		hidden[e.Name] = e.Hidden
	}
	if want := map[string]bool{"tree": false, ".profile": true}; !maps.Equal(hidden, want) {
		t.Errorf("hidden = %v, want %v", hidden, want)
	}
	for _, c := range []struct {
		names []string
		want  int
	}{{[]string{"tree"}, 5}, {[]string{".profile"}, 0}, {[]string{"tree", ".profile"}, 5}} {
		if got, err := m.CountHidden(t.Context(), id, dir, c.names); err != nil || got.Count != c.want || !got.Complete {
			t.Errorf("%v: %+v, %v, want %d", c.names, got, err, c.want)
		}
	}
	if got, err := m.CountHidden(t.Context(), id, dir, []string{"tree", ".profile"}); err != nil || got.Items < 9 || got.Bytes != 9 {
		t.Errorf("size of the copy: %+v, %v", got, err)
	}
	if got, err := m.CountHidden(t.Context(), id, dir, []string{"gone", "tree"}); err != nil || got.Count != 5 || got.Complete {
		t.Errorf("with a missing folder: %+v, %v", got, err)
	}
	_, err = m.CountHidden(t.Context(), id, dir, []string{"../tree"})
	wantErr(t, err, "not a valid name")
}

func TestHiddenFiles(t *testing.T) {
	t.Run("this computer", func(t *testing.T) {
		m, dir := testManager(t), t.TempDir()
		hiddenTree(t, dir)
		// A link is copied as a link, so what it leads to does not count.
		if err := os.Symlink(dir, dir+"/tree/way"); err != nil {
			t.Skip(err)
		}
		before := tree(t, dir)
		checkHidden(t, m, "", filepath.ToSlash(dir))
		if after := tree(t, dir); after != before {
			t.Errorf("looking changed the folder: %s", after)
		}
	})
	t.Run("SFTP", func(t *testing.T) {
		ts := newTestServer(t)
		m, ids := signedIn(t, ts)
		link := openLink(t, m, FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, "")
		dir := ts.home + "/files"
		hiddenTree(t, dir)
		checkHidden(t, m, link.ID, dir)
	})
	t.Run("FTP", func(t *testing.T) {
		ts := newFTPServer(t, nil)
		m := testManager(t)
		link := openLink(t, m, ftpLogin(t, m, ts, ProtocolFTP), "f7p")
		listing, err := m.ListFiles(t.Context(), link.ID, "")
		if err != nil {
			t.Fatal(err)
		}
		if err := m.CreateFolder(t.Context(), link.ID, listing.Path, "files"); err != nil {
			t.Fatal(err)
		}
		up := t.TempDir()
		hiddenTree(t, up)
		dir := path.Join(listing.Path, "files")
		if got := runTransfer(t, m, TransferRequest{FromDir: up, Names: []string{"tree", ".profile"}, ToID: link.ID, ToDir: dir}); got.State != TransferSucceeded {
			t.Fatalf("upload = %+v", got)
		}
		checkHidden(t, m, link.ID, dir)
	})
}

// realServer signs in to an OpenSSH server that may be written to, such as a
// container: KLUSTR_TEST_SFTP=user@host:port and the private key's path in
// KLUSTR_TEST_SFTP_KEY. Without them the test is skipped.
func realServer(t *testing.T) (*Manager, FileLink, FileListing) {
	t.Helper()
	user, addr, ok := strings.Cut(os.Getenv("KLUSTR_TEST_SFTP"), "@")
	if !ok {
		t.Skip("KLUSTR_TEST_SFTP is not set")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	number, _ := strconv.Atoi(port)
	m := testManager(t)
	s, err := m.Add(Server{Name: "box", Host: host, Port: number, User: user, Auth: AuthKey, KeyPath: os.Getenv("KLUSTR_TEST_SFTP_KEY")}, "")
	if err != nil {
		t.Fatal(err)
	}
	login := FileLogin{ServerID: s.ID, Protocol: ProtocolSFTP}
	link, err := m.OpenFileLink(t.Context(), login, "")
	if err != nil || link.State != StateHostKey {
		t.Fatalf("first connection = %+v, %v", link, err)
	}
	if err := m.TrustFileLinkHostKey(link.ID, link.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	link = openLink(t, m, login, "")
	home, err := m.ListFiles(t.Context(), link.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	return m, link, home
}

func TestHiddenFilesOnARealServer(t *testing.T) {
	m, link, home := realServer(t)
	const folder = "klustr-hidden-test"
	if slices.ContainsFunc(home.Entries, func(e FileEntry) bool { return e.Name == folder }) {
		t.Fatalf("%s is already there", folder)
	}
	if err := m.CreateFolder(t.Context(), link.ID, home.Path, folder); err != nil {
		t.Fatal(err)
	}
	defer func() {
		done, err := m.DeleteFiles(t.Context(), link.ID, home.Path, []string{folder})
		if err != nil {
			t.Error(err)
			return
		}
		ended(t, m, done.ID)
	}()
	dir := path.Join(home.Path, folder)
	up, down := t.TempDir(), t.TempDir()
	hiddenTree(t, up)
	all := []string{"tree", ".profile"}
	if got := runTransfer(t, m, TransferRequest{FromDir: up, Names: all, ToID: link.ID, ToDir: dir}); got.State != TransferSucceeded {
		t.Fatalf("upload = %+v", got)
	}
	checkHidden(t, m, link.ID, dir)
	if got := runTransfer(t, m, TransferRequest{FromID: link.ID, FromDir: dir, Names: all, ToDir: down}); got.State != TransferSucceeded {
		t.Fatalf("download = %+v", got)
	}
	if got, want := tree(t, down), tree(t, up); got != want {
		t.Errorf("came back as %s, want %s", got, want)
	}
}
