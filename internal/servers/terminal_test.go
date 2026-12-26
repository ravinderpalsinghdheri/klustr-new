package servers

import (
	"testing"
	"time"
)

func TestEachShellHasItsOwnConnection(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	wantState(t, m, id, StateOnline)
	first, firstClosed := openShell(t, m, id)
	_, secondClosed := openShell(t, m, id)
	third, thirdClosed := openShell(t, m, id)
	if got := ts.loginCount(); got != 4 {
		t.Fatalf("%d logins, want one for the server and one for each shell", got)
	}

	ended := func(what string, closed <-chan error) error {
		t.Helper()
		select {
		case err := <-closed:
			return err
		case <-time.After(10 * time.Second):
			t.Fatalf("%s did not end", what)
			return nil
		}
	}
	m.StopTerminal(first)
	if err := ended("the stopped shell", firstClosed); err != nil {
		t.Errorf("a stopped shell reports %v", err)
	}
	ts.mu.Lock()
	second := ts.conns[len(ts.conns)-2]
	ts.mu.Unlock()
	_ = second.Close()
	if err := ended("the cut shell", secondClosed); err == nil {
		t.Error("a lost connection reports nothing")
	}
	select {
	case <-thirdClosed:
		t.Error("the third shell ended with the others")
	default:
	}
	wantState(t, m, id, StateOnline)

	_, _ = openShell(t, m, id)
	if got := ts.loginCount(); got != 5 {
		t.Errorf("%d logins after opening again, want 5", got)
	}
	m.StopTerminal(third)
	_ = ended("the third shell", thirdClosed)
}

func TestForgettingTheHostKeyEndsTheShells(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	_, closed := openShell(t, m, id)
	if err := m.ForgetHostKey(id); err != nil {
		t.Fatal(err)
	}
	select {
	case <-closed:
	case <-time.After(10 * time.Second):
		t.Fatal("the shell goes on")
	}
}

func TestClosingTheLastShellKeepsTheServerOnline(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	wantState(t, m, id, StateOnline)
	shared := m.conn(id).client
	term, closed := openShell(t, m, id)
	m.StopTerminal(term)
	m.StopTerminal(term)
	if err := <-closed; err != nil {
		t.Errorf("a closed shell reports %v", err)
	}
	m.StopTerminal(term)
	wantState(t, m, id, StateOnline)
	if m.conn(id).client != shared {
		t.Error("the monitoring connection was replaced")
	}
}

func TestAShellThatDoesNotCloseIsCutOff(t *testing.T) {
	_, g, m, id := behindGateway(t)
	term, closed := openShell(t, m, id)
	g.frozen.Store(true)
	start := time.Now()
	m.StopTerminal(term)
	select {
	case err := <-closed:
		if err != nil {
			t.Errorf("reports %v", err)
		}
		if took := time.Since(start); took < closeTimeout {
			t.Errorf("cut off after %v", took)
		}
	case <-time.After(2 * closeTimeout):
		t.Fatal("the shell goes on")
	}
}
