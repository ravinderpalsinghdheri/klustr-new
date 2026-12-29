package audit

import (
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func ended(t *testing.T, r *Recorder, c *clock, name string) string {
	t.Helper()
	st := start(c, ByUser)
	st.ServerID, st.ServerName = name, name
	s := r.Begin(st)
	s.Connected("10.1.1.1")
	c.advance(time.Minute)
	s.End("done")
	flush(t, r)
	return s.ID()
}

func TestCommentsKeepEveryVersionAndOnlyTheirAuthorChangesThem(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	id := ended(t, r, c, "web")
	if _, err := r.AddComment(id, "", "  "); err == nil {
		t.Fatal("an empty comment is refused")
	}
	if _, err := r.AddComment(id, "gossip", "x"); err == nil {
		t.Fatal("an unknown category is refused")
	}
	if _, err := r.AddComment("nope", "", "x"); err == nil {
		t.Fatal("a comment needs a session")
	}
	if _, err := r.AddComment(id, "", strings.Repeat("é", maxCommentLen+1)); err == nil {
		t.Fatal("a long comment is refused")
	}
	first, err := r.AddComment(id, "deployment", "Production deployment completed")
	if err != nil {
		t.Fatal(err)
	}
	c.advance(time.Second)
	second, _ := r.AddComment(id, "", "Checked the logs")
	c.advance(time.Second)
	if err := r.EditComment(first.ID, "deployment", "Deployment of 2.4 completed"); err != nil {
		t.Fatal(err)
	}
	c.advance(time.Second)
	if err := r.DeleteComment(second.ID); err != nil {
		t.Fatal(err)
	}
	if err := r.EditComment(second.ID, "", "again"); err == nil {
		t.Fatal("a deleted comment cannot be edited")
	}

	d, err := r.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Comments) != 2 {
		t.Fatalf("comments %+v", d.Comments)
	}
	got := d.Comments[0]
	if got.Text != "Deployment of 2.4 completed" || got.EditedAt == "" || !got.Mine || got.Author != r.User() || len(got.Revisions) != 2 {
		t.Fatalf("unexpected comment %+v", got)
	}
	if got.Revisions[0].Text != "Production deployment completed" || got.Revisions[1].Action != "edited" {
		t.Fatalf("revisions %+v", got.Revisions)
	}
	gone := d.Comments[1]
	if gone.DeletedAt == "" || gone.Text != "" || gone.Mine || gone.DeletedBy != r.User() {
		t.Fatalf("deleted comment %+v", gone)
	}
	for _, v := range gone.Revisions {
		if v.Text != "" {
			t.Fatalf("a deleted comment's text is not shown again: %+v", v)
		}
	}
	if d.Session.Comments != 1 {
		t.Fatalf("the row counts the comments that stand: %d", d.Session.Comments)
	}
	types := make([]string, 0, len(d.Events))
	for _, e := range d.Events {
		types = append(types, e.Type)
	}
	if !strings.Contains(strings.Join(types, " "), "comment-added comment-added comment-edited comment-deleted") {
		t.Fatalf("timeline %v", types)
	}

	// Somebody else's comment is theirs to change.
	r.user = "someone-else"
	if err := r.EditComment(first.ID, "", "mine now"); err == nil || !strings.Contains(err.Error(), "only") {
		t.Fatalf("edit by another user: %v", err)
	}
	if err := r.DeleteComment(first.ID); err == nil {
		t.Fatal("delete by another user is refused")
	}
	d, _ = r.Get(id)
	if d.Comments[0].Mine {
		t.Fatal("not mine")
	}
}

func TestReferences(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	id := ended(t, r, c, "web")
	other := ended(t, r, c, "db")
	for _, bad := range []struct{ typ, ref string }{{"ticket", "DEP-1"}, {"incident", ""}, {"incident", "INC 204"}, {"incident", "-x"}} {
		if _, err := r.AddReference(id, bad.typ, bad.ref, ""); err == nil {
			t.Fatalf("%q %q is refused", bad.typ, bad.ref)
		}
	}
	dep, err := r.AddReference(id, "deployment", " DEP-1024 ", "Release 2.4")
	if err != nil {
		t.Fatal(err)
	}
	if dep.RefID != "DEP-1024" {
		t.Fatalf("ref %+v", dep)
	}
	if _, err := r.AddReference(id, "deployment", "DEP-1024", ""); err == nil {
		t.Fatal("the same reference twice is refused")
	}
	c.advance(time.Second)
	if _, err := r.AddReference(id, "incident", "INC-204", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddReference(other, "change", "CHG-501", ""); err != nil {
		t.Fatal(err)
	}
	page, _ := r.List(Filter{ServerID: "web"})
	if got := strings.Join(page.Rows[0].References, ","); got != "DEP-1024,INC-204" {
		t.Fatalf("row references %q", got)
	}
	check := func(f Filter, want int) {
		t.Helper()
		page, err := r.List(f)
		if err != nil {
			t.Fatal(err)
		}
		if page.Total != want {
			t.Fatalf("%+v: %d sessions, want %d", f, page.Total, want)
		}
	}
	check(Filter{RefType: "incident"}, 1)
	check(Filter{RefID: "chg"}, 1)
	check(Filter{RefType: "change", RefID: "inc"}, 0)
	check(Filter{Search: "dep-10"}, 1)
	if err := r.RemoveReference(dep.ID); err != nil {
		t.Fatal(err)
	}
	check(Filter{RefID: "DEP"}, 0)
	d, _ := r.Get(id)
	if len(d.References) != 2 || d.References[0].RemovedAt == "" || d.References[0].RemovedBy != r.User() {
		t.Fatalf("a removed reference stays on record: %+v", d.References)
	}
	if _, err := r.AddComment(other, "", "x"); err != nil {
		t.Fatal(err)
	}
	check(Filter{HasComments: true}, 1)
}

func TestExportRespectsTheFiltersAndDefusesFormulas(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	web := ended(t, r, c, "web")
	ended(t, r, c, "db")
	if _, err := r.AddComment(web, "", "=HYPERLINK(\"http://x\")"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddReference(web, "deployment", "DEP-7", ""); err != nil {
		t.Fatal(err)
	}
	data, n, err := r.Export(Filter{ServerID: "web"}, FormatCSV)
	if err != nil {
		t.Fatal(err)
	}
	records, err := csv.NewReader(strings.NewReader(string(data))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 || len(records) != 2 || records[0][0] != "Session ID" || records[1][0] != web {
		t.Fatalf("csv %q", records)
	}
	row := strings.Join(records[1], "\x00")
	if !strings.Contains(row, "deployment DEP-7") || strings.Contains(row, "\x00=") {
		t.Fatalf("csv row %q", records[1])
	}
	if got := safeCell("-1+1"); got != "'-1+1" {
		t.Fatalf("safeCell = %q", got)
	}

	data, n, err = r.Export(Filter{}, FormatJSON)
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		ExportedBy string `json:"exportedBy"`
		Sessions   []struct {
			ID             string            `json:"id"`
			Events         []json.RawMessage `json:"events"`
			CommentEntries []Comment         `json:"commentEntries"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	if n != 2 || len(file.Sessions) != 2 || file.ExportedBy != r.User() || len(file.Sessions[1].Events) == 0 {
		t.Fatalf("json %s", data)
	}
	if _, _, err := r.Export(Filter{}, "xml"); err == nil {
		t.Fatal("an unknown format is refused")
	}
	if err := r.RecordExport(FormatCSV, 1, Filter{ServerID: "web"}, "out.csv"); err != nil {
		t.Fatal(err)
	}
	trail, _ := r.AdminTrail(10)
	if len(trail) != 1 || trail[0].Action != AdminExport || !strings.Contains(trail[0].Detail, "server=web") {
		t.Fatalf("trail %+v", trail)
	}
}

func TestRetentionDeletesOnlyWhatWasPreviewedAndConfirmed(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	old := ended(t, r, c, "old")
	kept := ended(t, r, c, "bookmarked")
	if err := r.SetBookmark(kept, true); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddComment(old, "", "x"); err != nil {
		t.Fatal(err)
	}
	open := r.Begin(start(c, ByUser))
	open.Connected("")
	flush(t, r)
	c.advance(40 * 24 * time.Hour)
	ended(t, r, c, "recent")

	p, err := r.RetentionPolicy()
	if err != nil || p.Days != 0 || !p.KeepBookmarked {
		t.Fatalf("default policy %+v, %v", p, err)
	}
	if err := r.SetRetentionPolicy(Retention{Days: -1}); err == nil {
		t.Fatal("a negative period is refused")
	}
	policy := Retention{Days: 30, KeepBookmarked: true}
	if err := r.SetRetentionPolicy(policy); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.RetentionPolicy(); got != policy {
		t.Fatalf("saved policy %+v", got)
	}
	pv, err := r.PreviewRetention(policy)
	if err != nil {
		t.Fatal(err)
	}
	// The open session and the bookmarked one stay.
	if pv.Sessions != 1 || pv.Comments != 1 || pv.KeptBookmarked != 1 || pv.Cutoff == "" || pv.Oldest == "" {
		t.Fatalf("preview %+v", pv)
	}
	if _, err := r.ApplyRetention(policy, 5); err == nil {
		t.Fatal("a count that changed since the preview deletes nothing")
	}
	n, err := r.ApplyRetention(policy, pv.Sessions)
	if err != nil || n != 1 {
		t.Fatalf("applied %d, %v", n, err)
	}
	page, _ := r.List(Filter{})
	if page.Total != 3 {
		t.Fatalf("%d sessions left, want 3", page.Total)
	}
	if _, err := r.Get(old); err == nil {
		t.Fatal("the old session is gone")
	}
	var orphans int
	_ = r.db.QueryRow(`SELECT (SELECT COUNT(*) FROM events WHERE session_id = ?) + (SELECT COUNT(*) FROM comments WHERE session_id = ?)`, old, old).Scan(&orphans)
	if orphans != 0 {
		t.Fatalf("%d rows of the deleted session are left", orphans)
	}
	trail, _ := r.AdminTrail(10)
	if len(trail) != 2 || trail[0].Action != AdminRetentionDelete || trail[1].Action != AdminRetentionPolicy {
		t.Fatalf("trail %+v", trail)
	}
	if pv, _ := r.PreviewRetention(Retention{Days: 30}); pv.Sessions != 1 {
		t.Fatalf("without keeping bookmarks the bookmarked one would go: %+v", pv)
	}
	if _, err := r.ApplyRetention(Retention{}, 0); err == nil {
		t.Fatal("keeping everything deletes nothing")
	}
}

func TestAVersionOneHistoryIsUpgraded(t *testing.T) {
	path := filepath.Join(t.TempDir(), "audit.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateV1(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO sessions (id, server_id, server_name, environment, host, port, remote_user, os_user, type, initiated_by, started_at, status, ended_at)
		VALUES ('old', 's', 'web', 'unclassified', 'h', 22, 'me', 'u', 'shared', 'user', 1, 'disconnected', 2)`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	r, _ := open(t, path)
	d, err := r.Get("old")
	if err != nil {
		t.Fatal(err)
	}
	if d.Session.Comments != 0 || len(d.Session.References) != 0 {
		t.Fatalf("upgraded row %+v", d.Session)
	}
	if _, err := r.AddComment("old", "", "after the upgrade"); err != nil {
		t.Fatal(err)
	}
}

func TestServerSummaryCountsCommentsAndReferences(t *testing.T) {
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	a := ended(t, r, c, "web")
	b := ended(t, r, c, "web")
	ended(t, r, c, "web")
	if _, err := r.AddComment(a, "", "deploy"); err != nil {
		t.Fatal(err)
	}
	gone, _ := r.AddComment(b, "", "oops")
	if err := r.DeleteComment(gone.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddReference(a, "deployment", "DEP-1", ""); err != nil {
		t.Fatal(err)
	}
	c.advance(time.Second)
	if _, err := r.AddReference(b, "incident", "INC-2", ""); err != nil {
		t.Fatal(err)
	}
	s, err := r.ServerSummary("web")
	if err != nil {
		t.Fatal(err)
	}
	if s.Total != 3 || s.WithComments != 1 || strings.Join(s.References, ",") != "INC-2,DEP-1" {
		t.Fatalf("summary %+v", s)
	}
	empty, err := r.ServerSummary("none")
	if err != nil || empty.References == nil || empty.Total != 0 {
		t.Fatalf("empty summary %+v, %v", empty, err)
	}
}

// A large history stays quick to page, filter and search.
func TestLargeHistoryStaysQuick(t *testing.T) {
	if testing.Short() || raceEnabled {
		t.Skip("large history: timings need a normal build")
	}
	r, c := open(t, filepath.Join(t.TempDir(), "audit.db"))
	const n = 100_000
	base := millis(c.now())
	err := r.do(func(db *sql.DB) error {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		stmt, err := tx.Prepare(`INSERT INTO sessions (id, server_id, server_name, environment, host, port, remote_user, os_user, source_ip, type,
			initiated_by, started_at, connected_at, ended_at, status, end_reason) VALUES (?, ?, ?, ?, ?, 22, ?, 'u', '10.0.0.1', 'shared', 'user', ?, ?, ?, ?, 'done')`)
		if err != nil {
			return err
		}
		envs := []string{"production", "staging", "development", "unclassified"}
		for i := range n {
			at := base - int64(i)*60_000
			status := StatusDisconnected
			if i%10 == 0 {
				status = StatusFailed
			}
			server := "srv-" + strconv.Itoa(i%200)
			if _, err := stmt.Exec("s"+strconv.Itoa(i), server, server, envs[i%4], "10.1.0."+strconv.Itoa(i%250), "user"+strconv.Itoa(i%30), at, at+1000, at+60_000, status); err != nil {
				return err
			}
		}
		return tx.Commit()
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []Filter{
		{},
		{Page: 500},
		{Environment: "production", Status: StatusFailed},
		{ServerID: "srv-7"},
		{Search: "user17"},
		{HasComments: true},
		{RefID: "DEP"},
	} {
		began := time.Now()
		page, err := r.List(f)
		if err != nil {
			t.Fatal(err)
		}
		took := time.Since(began)
		t.Logf("%+v: %d of %d in %s", f, len(page.Rows), page.Total, took)
		if took > 5*time.Second {
			t.Fatalf("%+v took %s", f, took)
		}
	}
	began := time.Now()
	if _, err := r.ServerSummary("srv-7"); err != nil {
		t.Fatal(err)
	}
	t.Logf("summary in %s", time.Since(began))
}
