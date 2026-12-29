package servers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"klustr/internal/audit"
)

func recorded(t *testing.T, m *Manager) *audit.Recorder {
	t.Helper()
	r, err := audit.Open(filepath.Join(t.TempDir(), "audit.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	m.SetRecorder(r)
	return r
}

// awaitSessions waits until the history holds what ok accepts; writes are
// asynchronous.
func awaitSessions(t *testing.T, r *audit.Recorder, what string, f audit.Filter, ok func([]audit.Row) bool) []audit.Row {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		page, err := r.List(f)
		if err != nil {
			t.Fatal(err)
		}
		if ok(page.Rows) {
			return page.Rows
		}
		if time.Now().After(deadline) {
			t.Fatalf("waited in vain for %s; have %+v", what, page.Rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func timeline(t *testing.T, r *audit.Recorder, id string) []string {
	t.Helper()
	d, err := r.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	types := make([]string, 0, len(d.Events))
	for _, e := range d.Events {
		types = append(types, e.Type)
	}
	return types
}

func TestConnectionsAndShellsAreRecorded(t *testing.T) {
	ts := newTestServer(t)
	m := testManager(t)
	r := recorded(t, m)
	s := addServer(t, m, ts, Server{Name: "web", User: "me", Auth: AuthPassword, Tags: []string{"prod"}}, ts.password)
	st, err := m.Check(t.Context(), s.ID, false)
	if err != nil || st.State != StateHostKey {
		t.Fatalf("first check = %+v, %v", st, err)
	}
	// The unconfirmed host key is a refusal, recorded once.
	awaitSessions(t, r, "the host key refusal", audit.Filter{Status: audit.StatusFailed}, func(rows []audit.Row) bool {
		return len(rows) == 1 && rows[0].InitiatedBy == audit.ByBackground && strings.Contains(rows[0].EndReason, "host key")
	})
	if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	wantState(t, m, s.ID, StateOnline)
	shared := awaitSessions(t, r, "the shared connection", audit.Filter{Type: audit.TypeShared, Status: audit.StatusConnected}, func(rows []audit.Row) bool {
		return len(rows) == 1
	})[0]
	if shared.Environment != audit.EnvProduction || shared.RemoteUser != "me" || shared.ServerName != "web" || shared.SourceIP == "" || shared.Port != ts.addr.Port {
		t.Fatalf("unexpected shared session %+v", shared)
	}

	term, closed := openShell(t, m, s.ID)
	awaitSessions(t, r, "the terminal", audit.Filter{Type: audit.TypeTerminal, Status: audit.StatusConnected}, func(rows []audit.Row) bool { return len(rows) == 1 })
	m.TerminalInput(term, "exit\n")
	<-closed
	rows := awaitSessions(t, r, "the terminal's end", audit.Filter{Type: audit.TypeTerminal}, func(rows []audit.Row) bool {
		return len(rows) == 1 && rows[0].Status == audit.StatusDisconnected
	})
	if rows[0].EndReason != "The shell exited" || rows[0].Seconds < 0 || rows[0].InitiatedBy != audit.ByUser {
		t.Fatalf("unexpected terminal session %+v", rows[0])
	}
	got := strings.Join(timeline(t, r, rows[0].ID), " ")
	if got != "initiated connected terminal-opened terminal-closed disconnected" {
		t.Fatalf("terminal timeline %q", got)
	}
	// Exiting the last shell signs out of the server.
	awaitSessions(t, r, "the sign-out", audit.Filter{ServerID: s.ID, Type: audit.TypeShared, Status: audit.StatusDisconnected}, func(rows []audit.Row) bool {
		return len(rows) == 1 && strings.HasPrefix(rows[0].EndReason, "Signed out")
	})
}

func TestARefusedPasswordIsRecorded(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	r := recorded(t, m)
	if err := m.SetSecret(id, "wrong"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Check(t.Context(), id, true); err == nil {
		st, _ := m.Check(t.Context(), id, false)
		if st.State != StateAuth {
			t.Fatalf("a wrong password signs in: %+v", st)
		}
	}
	rows := awaitSessions(t, r, "the refusal", audit.Filter{Status: audit.StatusFailed}, func(rows []audit.Row) bool { return len(rows) == 1 })
	if rows[0].InitiatedBy != audit.ByUser || rows[0].ConnectedAt != "" {
		t.Fatalf("unexpected session %+v", rows[0])
	}
	if got := timeline(t, r, rows[0].ID); got[len(got)-1] != audit.EventAuthFailed {
		t.Fatalf("timeline %v", got)
	}
}

func TestDisconnectAndRemovalEndTheRecord(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	r := recorded(t, m)
	wantState(t, m, id, StateOnline)
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	awaitSessions(t, r, "the disconnect", audit.Filter{Status: audit.StatusDisconnected}, func(rows []audit.Row) bool {
		return len(rows) == 1 && rows[0].EndReason == "Disconnected by the user"
	})
	if _, err := m.Check(t.Context(), id, true); err != nil {
		t.Fatal(err)
	}
	if err := m.Remove(id); err != nil {
		t.Fatal(err)
	}
	rows := awaitSessions(t, r, "the removal", audit.Filter{}, func(rows []audit.Row) bool {
		return len(rows) == 2 && rows[0].EndReason == "The server was removed from Nemesis"
	})
	// The history outlives the server.
	if rows[0].ServerName != "web" || rows[1].InitiatedBy != audit.ByBackground {
		t.Fatalf("unexpected rows %+v", rows)
	}
}

func TestALostConnectionIsRecorded(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	r := recorded(t, m)
	m.keepAlive = 50 * time.Millisecond
	wantState(t, m, id, StateOnline)
	ts.dropAll()
	awaitSessions(t, r, "the loss", audit.Filter{Status: audit.StatusDisconnected}, func(rows []audit.Row) bool {
		return len(rows) == 1 && strings.HasPrefix(rows[0].EndReason, "The connection was lost")
	})
}

func TestWithoutARecorderNothingChanges(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	wantState(t, m, id, StateOnline)
	_, closed := openShell(t, m, id)
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	<-closed
}

func TestEnvironmentComesFromGroupsRoleAndTags(t *testing.T) {
	m := testManager(t)
	s, err := m.Add(Server{Name: "a", Host: "10.0.0.9", User: "me", Auth: AuthAgent}, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := m.Environment(s); got != audit.EnvUnclassified {
		t.Fatalf("got %q", got)
	}
	if _, err := m.SaveGroup(Group{Name: "Staging", ServerIDs: []string{s.ID}}); err != nil {
		t.Fatal(err)
	}
	if got := m.Environment(s); got != audit.EnvStaging {
		t.Fatalf("got %q", got)
	}
	s.Role = "Production DB"
	if got := m.Environment(s); got != audit.EnvProduction {
		t.Fatalf("got %q", got)
	}
	// What the user chose for a group counts before any name, and the riskiest
	// choice before the others.
	for _, tc := range [][2]string{{"Testing", audit.EnvTesting}, {"Customer demo", audit.EnvTesting}, {"development", audit.EnvDevelopment}, {"Production", audit.EnvProduction}} {
		if _, err := m.SaveGroup(Group{Name: "Group " + tc[0], Environment: tc[0], ServerIDs: []string{s.ID}}); err != nil {
			t.Fatal(err)
		}
		if got := m.Environment(s); got != tc[1] {
			t.Errorf("%s: got %q", tc[0], got)
		}
	}
}

func TestFailureEventTellsTimeoutsApart(t *testing.T) {
	timeout := &net.OpError{Op: "dial", Net: "tcp", Err: os.ErrDeadlineExceeded}
	for _, tc := range []struct {
		err  error
		want string
	}{
		{fmt.Errorf("no connection to h:22: %w", timeout), audit.EventTimedOut},
		{context.DeadlineExceeded, audit.EventTimedOut},
		{errors.New("ssh: handshake failed: read tcp 1.2.3.4:22: i/o timeout"), audit.EventTimedOut},
		{&connectError{state: StateAuth, msg: "refused"}, audit.EventAuthFailed},
		{errors.New("connection refused"), audit.EventConnectFailed},
	} {
		if got := FailureEvent(tc.err); got != tc.want {
			t.Errorf("FailureEvent(%v) = %s, want %s", tc.err, got, tc.want)
		}
	}
}
