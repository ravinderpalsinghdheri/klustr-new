package servers

import (
	"math"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestSplitName(t *testing.T) {
	for name, want := range map[string][2]string{
		"notes.txt": {"notes", ".txt"}, ".env": {".env", ""}, "site.tar.gz": {"site", ".tar.gz"}, "docs": {"docs", ""},
		".tar.gz": {".tar", ".gz"}, "a.b.c": {"a.b", ".c"}, "..x": {"..x", ""},
	} {
		if base, ext := splitName(name); [2]string{base, ext} != want {
			t.Errorf("%s = %q %q", name, base, ext)
		}
	}
}

func TestCopyUnderAnotherName(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	from := t.TempDir()
	write(t, from+"/a.txt", "new a", 0o644)
	write(t, from+"/a-2.txt", "new a-2", 0o644)
	write(t, from+"/d/sub/f", "new f", 0o600)
	write(t, ts.home+"/a.txt", "old a", 0o644)
	write(t, ts.home+"/d/keep", "old", 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"a.txt", "a-2.txt", "d"}, ToID: ids[0], ToDir: ts.home}
	if got, err := m.TransferConflicts(t.Context(), r); err != nil || !slices.Equal(got, []string{"a.txt", "d"}) {
		t.Errorf("conflicts = %v, %v", got, err)
	}
	r.OnConflict = ConflictRename
	got := runTransfer(t, m, r)
	// a-2.txt is free on the server, but another picked item goes there.
	if got.State != TransferSucceeded || got.Request.As["a.txt"] != "a-3.txt" || got.Request.As["d"] != "d-2" || len(got.Request.As) != 2 {
		t.Fatalf("%+v", got)
	}
	for file, want := range map[string]string{"a.txt": "old a", "a-2.txt": "new a-2", "a-3.txt": "new a", "d/keep": "old", "d-2/sub/f": "new f"} {
		if text := read(t, ts.home+"/"+file); text != want {
			t.Errorf("%s = %q", file, text)
		}
	}
	if _, err := os.Stat(ts.home + "/d/sub"); err == nil {
		t.Error("the renamed folder was merged too")
	}
	noParts(t, ts.home)

	// Back down, under a name of the user's.
	down := t.TempDir()
	back := TransferRequest{FromID: ids[0], FromDir: ts.home, Names: []string{"d-2"}, ToDir: down, As: map[string]string{"d-2": "mine"}}
	if got := runTransfer(t, m, back); got.State != TransferSucceeded || read(t, down+"/mine/sub/f") != "new f" {
		t.Errorf("%+v", got)
	}
	if got, err := m.TransferConflicts(t.Context(), back); err != nil || !slices.Equal(got, []string{"mine"}) {
		t.Errorf("conflicts = %v, %v", got, err)
	}
	for _, as := range []string{"../out", "..", "a/b"} {
		back.As = map[string]string{"d-2": as}
		if _, err := m.StartTransfer(t.Context(), back); err == nil {
			t.Errorf("%q was accepted", as)
		}
	}
	r = TransferRequest{FromDir: from, Names: []string{"a.txt", "a-2.txt"}, ToID: ids[0], ToDir: ts.home, As: map[string]string{"a.txt": "a-2.txt"}}
	_, err := m.StartTransfer(t.Context(), r)
	wantErr(t, err, "two items would be called a-2.txt")
}

func TestPartsOfACopy(t *testing.T) {
	notRoot(t)
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	from := t.TempDir()
	write(t, from+"/good", "12345", 0o644)
	write(t, from+"/d/ok", "123", 0o644)
	write(t, from+"/d/denied", "12", 0o000)
	write(t, from+"/there", "1", 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"good", "d", "there"}, ToID: ids[0], ToDir: ts.home}
	write(t, ts.home+"/there", "old", 0o644)
	r.OnConflict = ConflictSkip
	got := runTransfer(t, m, r)
	if got.State != TransferFailed || len(got.Parts) != 3 {
		t.Fatalf("%+v", got)
	}
	good, d, there := got.Parts[0], got.Parts[1], got.Parts[2]
	if good != (TransferPart{Name: "good", DoneBytes: 5, TotalBytes: 5, DoneItems: 1, TotalItems: 1}) {
		t.Errorf("good = %+v", good)
	}
	if d.DoneBytes != 3 || d.TotalBytes != 5 || d.DoneItems != 2 || d.TotalItems != 3 || !strings.Contains(d.Error, "permission denied") {
		t.Errorf("d = %+v", d)
	}
	if there.SkippedItems != 1 || there.Error != "" {
		t.Errorf("there = %+v", there)
	}
	// What was copied is not copied again.
	_ = os.Chmod(from+"/d/denied", 0o644)
	write(t, ts.home+"/good", "mine now", 0o644)
	if _, err := m.RetryTransfer(t.Context(), got.ID); err != nil {
		t.Fatal(err)
	}
	got = ended(t, m, got.ID)
	if d := got.Parts[1]; got.State != TransferSucceeded || d.Error != "" || d.DoneBytes != 5 || d.DoneItems != 3 {
		t.Errorf("retried = %+v", got)
	}
	if read(t, ts.home+"/good") != "mine now" {
		t.Error("a retry copied a finished item again")
	}
	var bytes int64
	for _, p := range got.Parts {
		bytes += p.DoneBytes
	}
	if bytes != got.DoneBytes {
		t.Errorf("parts add up to %d, not %d", bytes, got.DoneBytes)
	}
}

func TestSameCopyTwice(t *testing.T) {
	ts := newTestServer(t)
	m, ids := signedIn(t, ts)
	from := t.TempDir()
	write(t, from+"/big", noise(48<<20), 0o644)
	r := TransferRequest{FromDir: from, Names: []string{"big"}, ToID: ids[0], ToDir: ts.home, OnConflict: ConflictReplace}
	first, err := m.StartTransfer(t.Context(), r)
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.StartTransfer(t.Context(), r)
	wantErr(t, err, "big is already being copied there")
	ended(t, m, first.ID)
	if got := runTransfer(t, m, r); got.State != TransferSucceeded {
		t.Errorf("%+v", got)
	}
}

type tightTarget struct {
	target
	free int64
}

func (p tightTarget) freeSpace() int64 { return p.free }

func TestRoomForACopy(t *testing.T) {
	job := func() *transfer {
		return &transfer{info: Transfer{ToName: "web", TotalBytes: 3 << 20, DoneBytes: 1 << 20}}
	}
	r := TransferRequest{ToDir: "/srv"}
	wantErr(t, job().checkRoom(tightTarget{free: 1 << 20}, r), "web needs 2.0 MiB, but only 1.0 MiB is free in /srv")
	for _, free := range []int64{2 << 20, unknownSpace} {
		if err := job().checkRoom(tightTarget{free: free}, r); err != nil {
			t.Errorf("%d: %v", free, err)
		}
	}
	replacing := job()
	r.OnConflict = ConflictReplace
	if err := replacing.checkRoom(tightTarget{}, r); err != nil || !strings.Contains(replacing.info.Note, "only 0 B is free") {
		t.Errorf("%v, %q", err, replacing.info.Note)
	}
	m := testManager(t)
	if free, err := m.FreeSpace(t.Context(), "", t.TempDir()); err != nil || free <= 0 {
		t.Errorf("this computer = %d, %v", free, err)
	}
	if free, _ := m.FreeSpace(t.Context(), "", "/no/such/folder"); free != unknownSpace {
		t.Errorf("a missing folder = %d", free)
	}
	if got := spaceOf(math.MaxUint64, 4096); got != math.MaxInt64 {
		t.Errorf("huge = %d", got)
	}
}
