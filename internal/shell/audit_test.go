package shell

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"klustr/internal/audit"
	"klustr/internal/servers"
)

func recorded(t *testing.T, m *Manager) *audit.Recorder {
	t.Helper()
	r, err := audit.Open(filepath.Join(t.TempDir(), "audit.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	m.SetRecorder(r, func(s servers.Server, by string, at time.Time) audit.Start {
		return audit.Start{ServerName: "box", Environment: audit.EnvStaging, Host: s.Host, Port: s.Port, RemoteUser: s.User, InitiatedBy: by, At: at}
	})
	return r
}

func awaitRows(t *testing.T, s *screen, r *audit.Recorder, what string, f audit.Filter, ok func([]audit.Row) bool) []audit.Row {
	t.Helper()
	var rows []audit.Row
	s.await(t, what, func() bool {
		page, err := r.List(f)
		if err != nil {
			t.Fatal(err)
		}
		rows = page.Rows
		return ok(rows)
	})
	return rows
}

func TestReconnectsStayInOneRecordedSession(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	r := recorded(t, m)
	id := connected(t, m, s, ts, true)
	// The host key question came first, as a refused attempt.
	awaitRows(t, s, r, "the refusal", audit.Filter{Status: audit.StatusFailed}, func(rows []audit.Row) bool { return len(rows) == 1 })

	ts.drop()
	s.await(t, "a second shell", func() bool { return strings.Count(s.text(id), "ready") == 2 })
	s.awaitState(t, id, Connected)
	rows := awaitRows(t, s, r, "the reconnect", audit.Filter{Status: audit.StatusConnected}, func(rows []audit.Row) bool {
		return len(rows) == 1 && rows[0].Reconnects == 1
	})
	if rows[0].Type != audit.TypeDedicated || rows[0].Environment != audit.EnvStaging || rows[0].ServerName != "box" {
		t.Fatalf("unexpected session %+v", rows[0])
	}
	m.Close(window, id)
	rows = awaitRows(t, s, r, "the end", audit.Filter{Status: audit.StatusDisconnected}, func(rows []audit.Row) bool { return len(rows) == 1 })
	if rows[0].EndReason != "The shell tab was closed" {
		t.Fatalf("unexpected end %+v", rows[0])
	}
	d, err := r.Get(rows[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	types := make([]string, 0, len(d.Events))
	for _, e := range d.Events {
		types = append(types, e.Type)
	}
	got := strings.Join(types, " ")
	for _, want := range []string{"initiated connected terminal-opened", "terminal-closed lost", "reconnected terminal-opened", "terminal-closed disconnected"} {
		if !strings.Contains(got, want) {
			t.Fatalf("timeline %q lacks %q", got, want)
		}
	}
}

func TestARefusedPasswordIsRecordedOnce(t *testing.T) {
	ts := newTestServer(t)
	m, s := newTestManager(t)
	r := recorded(t, m)
	id := connected(t, m, s, ts, false)
	m.Close(window, id)
	bad := open(t, m, ts, "wrong", false)
	connect(t, m, bad)
	s.awaitState(t, bad, Failed)
	rows := awaitRows(t, s, r, "the refusal", audit.Filter{Status: audit.StatusFailed}, func(rows []audit.Row) bool {
		return len(rows) == 2
	})
	d, _ := r.Get(rows[0].ID)
	if last := d.Events[len(d.Events)-1]; last.Type != audit.EventAuthFailed {
		t.Fatalf("last event %+v", last)
	}
}
