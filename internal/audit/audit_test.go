package audit

import (
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func open(t *testing.T, path string) (*Recorder, *clock) {
	t.Helper()
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Date(2026, 12, 29, 9, 15, 2, 0, time.UTC)}
	r.now = c.now
	t.Cleanup(func() { _ = r.Close() })
	return r, c
}

// flush waits until every queued write is done.
func flush(t *testing.T, r *Recorder) {
	t.Helper()
	if err := r.do(func(_ *sql.DB) error { return nil }); err != nil {
		t.Fatal(err)
	}
}

func start(c *clock, by string) Start {
	return Start{
		ServerID: "web", ServerName: "web-1", Environment: EnvProduction, Host: "10.0.0.3", Port: 22,
		RemoteUser: "deploy", Type: TypeTerminal, InitiatedBy: by, At: c.now(),
	}
}

func TestSessionLifecycleIsRecordedInOrder(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	s := r.Begin(start(c, ByUser))
	c.advance(2 * time.Second)
	s.Connected("192.168.1.10")
	c.advance(4 * time.Second)
	s.Event(EventTerminalOpened, "Shell opened")
	c.advance(5 * time.Minute)
	s.Reconnected("192.168.1.11")
	c.advance(10 * time.Minute)
	s.End("Closed by the user")
	s.End("a second end is ignored")
	s.Event(EventTerminalClosed, "after the end, ignored")
	flush(t, r)

	page, err := r.List(Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Rows) != 1 {
		t.Fatalf("want one session, got %+v", page)
	}
	row := page.Rows[0]
	if row.Status != StatusDisconnected || row.EndReason != "Closed by the user" || row.Reconnects != 1 {
		t.Fatalf("unexpected row %+v", row)
	}
	if row.SourceIP != "192.168.1.11" || row.RemoteUser != "deploy" || row.User != r.User() {
		t.Fatalf("unexpected identity %+v", row)
	}
	if row.StartedAt != "2026-12-29T09:15:02.000Z" || row.ConnectedAt != "2026-12-29T09:15:04.000Z" {
		t.Fatalf("unexpected times %+v", row)
	}
	// Signed in from 09:15:04 until 15m04s later.
	if row.Seconds != 15*60+4 {
		t.Fatalf("seconds = %d", row.Seconds)
	}

	d, err := r.Get(row.ID)
	if err != nil {
		t.Fatal(err)
	}
	types := make([]string, 0, len(d.Events))
	for _, e := range d.Events {
		types = append(types, e.Type)
	}
	want := []string{EventInitiated, EventConnected, EventTerminalOpened, EventReconnected, EventDisconnected}
	if len(types) != len(want) {
		t.Fatalf("events %v, want %v", types, want)
	}
	for i := range want {
		if types[i] != want[i] {
			t.Fatalf("events %v, want %v", types, want)
		}
	}
	if d.Events[0].Actor != r.User() {
		t.Fatalf("a session the user started names them: %+v", d.Events[0])
	}
}

func TestFailedSignInHasNoDurationOrConnectTime(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	s := r.Begin(start(c, ByUser))
	c.advance(time.Second)
	s.Fail(EventAuthFailed, "The server refused to sign in deploy")
	flush(t, r)
	page, _ := r.List(Filter{})
	row := page.Rows[0]
	if row.Status != StatusFailed || row.ConnectedAt != "" || row.Seconds != 0 || row.EndedAt == "" {
		t.Fatalf("unexpected row %+v", row)
	}
	d, _ := r.Get(row.ID)
	if last := d.Events[len(d.Events)-1]; last.Type != EventAuthFailed {
		t.Fatalf("last event %+v", last)
	}
	// Ending a session that never signed in is a failure, not a disconnect.
	s2 := r.Begin(start(c, ByBackground))
	s2.End("no route to host")
	flush(t, r)
	failed, _ := r.List(Filter{Status: StatusFailed})
	if failed.Total != 2 {
		t.Fatalf("want 2 failed sessions, got %d", failed.Total)
	}
}

func TestOpenSessionShowsTimeSoFar(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	s := r.Begin(start(c, ByUser))
	s.Connected("")
	flush(t, r)
	c.advance(90 * time.Second)
	page, _ := r.List(Filter{})
	if page.Rows[0].Status != StatusConnected || page.Rows[0].Seconds != 90 || page.Rows[0].EndedAt != "" {
		t.Fatalf("unexpected row %+v", page.Rows[0])
	}
}

func TestLeftoverSessionsAreInterruptedWithoutAnEndTime(t *testing.T) {
	path := filepath.Join(t.TempDir(), "audit.db")
	r, c := open(t, path)
	s := r.Begin(start(c, ByUser))
	s.Connected("")
	flush(t, r)
	// A crash: the file is left as it is, without Close ending the session.
	r.closed.Store(true)
	close(r.stop)
	<-r.stopped
	_ = r.db.Close()

	r2, _ := open(t, path)
	page, err := r2.List(Filter{})
	if err != nil {
		t.Fatal(err)
	}
	row := page.Rows[0]
	if row.Status != StatusInterrupted || row.EndedAt != "" || row.Seconds != -1 {
		t.Fatalf("unexpected row %+v", row)
	}
}

func TestCloseEndsOpenSessions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "audit.db")
	r, c := open(t, path)
	s := r.Begin(start(c, ByUser))
	s.Connected("")
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	r2, _ := open(t, path)
	page, _ := r2.List(Filter{})
	if page.Rows[0].Status != StatusDisconnected || page.Rows[0].EndReason != "Nemesis was closed" {
		t.Fatalf("unexpected row %+v", page.Rows[0])
	}
	// Recording after Close is dropped, never a panic.
	s.Event(EventTerminalOpened, "")
	r.Begin(start(c, ByUser)).Connected("")
}

func TestFiltersSearchSortAndPages(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	for i, name := range []string{"web-1", "db-1", "web-2"} {
		st := start(c, ByUser)
		st.ServerID, st.ServerName = name, name
		if i == 1 {
			st.Environment, st.RemoteUser, st.Type = EnvStaging, "postgres", TypeShared
		}
		s := r.Begin(st)
		s.Connected("10.1.1." + string(rune('1'+i)))
		c.advance(time.Hour)
	}
	flush(t, r)
	check := func(f Filter, want ...string) {
		t.Helper()
		page, err := r.List(f)
		if err != nil {
			t.Fatal(err)
		}
		got := make([]string, 0, len(page.Rows))
		for _, row := range page.Rows {
			got = append(got, row.ServerName)
		}
		if len(got) != len(want) {
			t.Fatalf("%+v: got %v, want %v", f, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%+v: got %v, want %v", f, got, want)
			}
		}
	}
	check(Filter{}, "web-2", "db-1", "web-1")
	check(Filter{Oldest: true}, "web-1", "db-1", "web-2")
	check(Filter{Environment: EnvStaging}, "db-1")
	check(Filter{RemoteUser: "postgres"}, "db-1")
	check(Filter{Type: TypeTerminal}, "web-2", "web-1")
	check(Filter{Search: "WEB"}, "web-2", "web-1")
	check(Filter{Search: "10.1.1.2"}, "db-1")
	check(Filter{Search: "%"})
	check(Filter{ServerIDs: []string{"web-1", "web-2"}}, "web-2", "web-1")
	check(Filter{From: "2026-12-29T10:00:00Z", To: "2026-12-29T11:00:00Z"}, "db-1")
	check(Filter{PageSize: 2, Page: 2}, "web-1")
	page, _ := r.List(Filter{PageSize: 2})
	if page.Total != 3 {
		t.Fatalf("total = %d", page.Total)
	}
	if _, err := r.List(Filter{From: "yesterday"}); err == nil {
		t.Fatal("a bad date is refused")
	}
}

func TestBookmarksPersistAndAreNoted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "audit.db")
	r, c := open(t, path)
	s := r.Begin(start(c, ByUser))
	flush(t, r)
	if err := r.SetBookmark(s.ID(), true); err != nil {
		t.Fatal(err)
	}
	if err := r.SetBookmark(s.ID(), true); err != nil {
		t.Fatal(err)
	}
	if err := r.SetBookmark("nope", true); err == nil {
		t.Fatal("an unknown session is refused")
	}
	_ = r.Close()
	r2, _ := open(t, path)
	page, _ := r2.List(Filter{Bookmarked: true})
	if page.Total != 1 || !page.Rows[0].Bookmarked {
		t.Fatalf("unexpected page %+v", page)
	}
	d, _ := r2.Get(s.ID())
	var added int
	for _, e := range d.Events {
		if e.Type == EventBookmarkAdded {
			added++
			if e.Source != SourceUser || e.Actor != r2.User() {
				t.Fatalf("unexpected event %+v", e)
			}
		}
	}
	if added != 1 {
		t.Fatalf("want one bookmark event, got %d", added)
	}
	if err := r2.SetBookmark(s.ID(), false); err != nil {
		t.Fatal(err)
	}
	page, _ = r2.List(Filter{Bookmarked: true})
	if page.Total != 0 {
		t.Fatal("bookmark removed")
	}
}

func TestServerSummary(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	a := r.Begin(start(c, ByUser))
	a.Connected("")
	a.End("done")
	c.advance(time.Minute)
	b := r.Begin(start(c, ByUser))
	b.Fail(EventAuthFailed, "refused")
	flush(t, r)
	s, err := r.ServerSummary("web")
	if err != nil {
		t.Fatal(err)
	}
	if s.Total != 2 || s.Successful != 1 || s.Failed != 1 || s.LastRemoteUser != "deploy" || s.LastConnected != "2026-12-29T09:15:02.000Z" {
		t.Fatalf("unexpected summary %+v", s)
	}
	empty, err := r.ServerSummary("other")
	if err != nil || empty.Total != 0 || empty.LastConnected != "" {
		t.Fatalf("unexpected empty summary %+v, %v", empty, err)
	}
}

func TestFullQueueDropsWithoutBlocking(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	hold := make(chan struct{})
	r.enqueue(func(_ *sql.DB) error { <-hold; return nil })
	done := make(chan struct{})
	go func() {
		s := r.Begin(start(c, ByUser))
		for range queueSize + 100 {
			s.Event(EventTerminalOpened, "")
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("recording blocked on a full queue")
	}
	close(hold)
	if r.Health().Dropped == 0 {
		t.Fatal("dropped entries are counted")
	}
}

func TestFileIsPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX permissions")
	}
	path := filepath.Join(t.TempDir(), "sub", "audit.db")
	open(t, path)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
}

func TestNilRecorderRecordsNothing(t *testing.T) {
	var r *Recorder
	s := r.Begin(Start{})
	s.Connected("")
	s.Event(EventTerminalOpened, "")
	s.Reconnected("")
	s.End("")
	if s.ID() != "" || r.User() != "" || r.Close() != nil {
		t.Fatal("nil recorder")
	}
	if _, err := r.List(Filter{}); err == nil {
		t.Fatal("listing without a history says so")
	}
}

func TestEnvironment(t *testing.T) {
	for _, tc := range []struct {
		labels []string
		want   string
	}{
		{[]string{"Production"}, EnvProduction},
		{[]string{"eu-prod-web"}, EnvProduction},
		{[]string{"dev", "prod"}, EnvProduction},
		{[]string{"Staging servers"}, EnvStaging},
		{[]string{"", "Web", "dev"}, EnvDevelopment},
		{[]string{"testing", "dev"}, EnvDevelopment},
		{[]string{"testing"}, EnvTesting},
		{[]string{"products"}, EnvUnclassified},
		{nil, EnvUnclassified},
	} {
		if got := Environment(tc.labels...); got != tc.want {
			t.Errorf("Environment(%q) = %q, want %q", tc.labels, got, tc.want)
		}
	}
}
