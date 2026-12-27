package servers

import (
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func TestOwnersInListings(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no UID")
	}
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	link := openLink(t, m, FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", link.ID} {
		listing, err := m.ListFiles(t.Context(), id, dir)
		if err != nil || len(listing.Entries) != 1 {
			t.Fatalf("%q: %+v, %v", id, listing, err)
		}
		e := listing.Entries[0]
		if e.UID != me.Uid || e.GID != strconv.Itoa(os.Getgid()) {
			t.Errorf("%q: IDs = %s:%s, want %s:%d", id, e.UID, e.GID, me.Uid, os.Getgid())
		}
		if id == "" && e.Owner != me.Username {
			t.Errorf("owner = %q, want %q", e.Owner, me.Username)
		}
	}
}

func TestOwnerNamesCommand(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs a shell")
	}
	asked := newOwnerNames().unknownIn([]FileEntry{{UID: "0", GID: "0"}, {UID: "3999999", GID: "0"}, {UID: "0; id", GID: ""}})
	if len(asked.users) != 2 || len(asked.groups) != 1 {
		t.Fatalf("asked = %+v", asked)
	}
	res, err := localShell(t.Context(), asked.command(), false)
	if err != nil {
		t.Fatal(err)
	}
	asked.read(res.stdout)
	entries := []FileEntry{{UID: "0", GID: "0"}, {UID: "3999999", GID: "0"}, {}}
	asked.fill(entries)
	if entries[0].Owner != "root" || entries[0].Group == "" || entries[1].Owner != "" || entries[2].Owner != "" || entries[2].Group != "" {
		t.Errorf("entries = %+v\n%s", entries, res.stdout)
	}
	if again := asked.unknownIn(entries); len(again.users)+len(again.groups) != 0 {
		t.Errorf("asked twice for %+v", again)
	}
}

func TestCreateFileOnThisComputer(t *testing.T) {
	m, _ := signedIn(t, newTestServer(t))
	dir := t.TempDir()
	for _, name := range []string{".env", "nginx.conf", "notes"} {
		if err := m.CreateFile(t.Context(), "", dir, name); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	kept := filepath.Join(dir, "kept")
	if err := os.WriteFile(kept, []byte("text"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.CreateFile(t.Context(), "", dir, "kept"); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("err = %v", err)
	}
	if text, _ := os.ReadFile(kept); string(text) != "text" {
		t.Errorf("the file was overwritten: %q", text)
	}
	for _, bad := range []string{"", "..", "a/b"} {
		if m.CreateFile(t.Context(), "", dir, bad) == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}
