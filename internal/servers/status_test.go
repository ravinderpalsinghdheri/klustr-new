package servers

import (
	"fmt"
	"math/rand/v2"
	"net"
	"sync/atomic"
	"testing"
	"time"
)

func wantState(t *testing.T, m *Manager, id, want string) Status {
	t.Helper()
	st, err := m.Check(t.Context(), id, false)
	if err != nil || st.State != want {
		t.Fatalf("status = %+v, %v; want %s", st, err, want)
	}
	return st
}

func changes(m *Manager) <-chan string {
	ch := make(chan string, 32)
	m.SetConnectionCallback(func(id string) { ch <- id })
	return ch
}

func wantChange(t *testing.T, ch <-chan string, id string) {
	t.Helper()
	select {
	case got := <-ch:
		if got != id {
			t.Errorf("change of %q, want %q", got, id)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("nobody was told that the connection changed")
	}
}

func openShell(t *testing.T, m *Manager, id string) (string, <-chan error) {
	t.Helper()
	closed := make(chan error, 1)
	term, err := m.OpenTerminal(t.Context(), id, 80, 24, &syncBuffer{}, func(err error) { closed <- err })
	if err != nil {
		t.Fatal(err)
	}
	return term, closed
}

func TestLoggingOutTakesTheServerOffline(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	ch := changes(m)
	first, firstClosed := openShell(t, m, id)
	wantChange(t, ch, id)
	second, secondClosed := openShell(t, m, id)

	m.StopTerminal(first)
	<-firstClosed
	wantState(t, m, id, StateOnline)

	m.TerminalInput(second, "exit\n")
	<-secondClosed
	wantChange(t, ch, id)
	logins := ts.loginCount()
	for range 3 {
		wantState(t, m, id, StateDisconnected)
	}
	if got := ts.loginCount(); got != logins {
		t.Errorf("signed in %d more times after the logout", got-logins)
	}

	_, _ = openShell(t, m, id)
	wantChange(t, ch, id)
	wantState(t, m, id, StateOnline)
}

func TestLogoutLeavesARunningTaskAlone(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	r, err := m.SaveRunbook(Runbook{Name: "wait", Script: "sleep 1; echo finished"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.RunRunbook(t.Context(), r.ID, []string{id}); err != nil {
		t.Fatal(err)
	}
	term, closed := openShell(t, m, id)
	m.StopTerminal(term)
	<-closed
	for deadline := time.Now().Add(10 * time.Second); m.busy(id); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the task did not end")
		}
	}
	if got := m.Tasks()[0]; got.State != TaskSucceeded {
		t.Errorf("task = %+v", got)
	}
}

// gateway sits in front of a server, so its network can fail and come back.
type gateway struct {
	ln     net.Listener
	addr   string
	target string
	frozen atomic.Bool
	conns  chan net.Conn
	// closed ends with the accept loop; only then is the port free again.
	closed chan struct{}
}

func newGateway(t *testing.T, target string) *gateway {
	t.Helper()
	g := &gateway{target: target, conns: make(chan net.Conn, 64)}
	// Below the range the system hands out by itself, or another connection
	// could take the port while the gateway is down.
	for range 50 {
		g.addr = fmt.Sprintf("127.0.0.1:%d", 20000+rand.IntN(10000))
		if ln, err := net.Listen("tcp", g.addr); err == nil {
			_ = ln.Close()
			g.up(t)
			t.Cleanup(g.down)
			return g
		}
	}
	t.Fatal("no free port")
	return nil
}

func (g *gateway) up(t *testing.T) {
	t.Helper()
	ln, err := net.Listen("tcp", g.addr)
	// A shell the test server is just starting holds a copy of the closed
	// listener until it execs.
	for deadline := time.Now().Add(5 * time.Second); err != nil && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
		ln, err = net.Listen("tcp", g.addr)
	}
	if err != nil {
		t.Fatal(err)
	}
	g.ln, g.addr, g.closed = ln, ln.Addr().String(), make(chan struct{})
	go func() {
		defer close(g.closed)
		for {
			in, err := ln.Accept()
			if err != nil {
				return
			}
			out, err := net.Dial("tcp", g.target)
			if err != nil {
				_ = in.Close()
				continue
			}
			g.conns <- in
			g.conns <- out
			go g.copy(out, in)
			go g.copy(in, out)
		}
	}()
}

func (g *gateway) copy(dst, src net.Conn) {
	buf := make([]byte, 32<<10)
	for {
		n, err := src.Read(buf)
		if err != nil {
			_ = dst.Close()
			return
		}
		if !g.frozen.Load() {
			_, _ = dst.Write(buf[:n])
		}
	}
}

func (g *gateway) down() {
	_ = g.ln.Close()
	<-g.closed
	for {
		select {
		case c := <-g.conns:
			_ = c.Close()
		default:
			return
		}
	}
}

func behindGateway(t *testing.T) (*testServer, *gateway, *Manager, string) {
	t.Helper()
	ts := newTestServer(t)
	g := newGateway(t, ts.addr.String())
	host, port, _ := net.SplitHostPort(g.addr)
	m := testManager(t)
	s, err := m.Add(Server{Name: "web", Host: host, Port: int(atoi64(port)), User: "me", Auth: AuthPassword}, ts.password)
	if err != nil {
		t.Fatal(err)
	}
	st := wantState(t, m, s.ID, StateHostKey)
	if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	return ts, g, m, s.ID
}

func TestStatusFollowsTheNetwork(t *testing.T) {
	_, g, m, id := behindGateway(t)
	ch := changes(m)
	wantState(t, m, id, StateOnline)
	wantChange(t, ch, id)
	g.down()
	wantChange(t, ch, id)
	wantState(t, m, id, StateOffline)
	g.up(t)
	wantState(t, m, id, StateOnline)

	// A server the user logged out of comes back after it has been away.
	term, closed := openShell(t, m, id)
	m.TerminalInput(term, "exit\n")
	<-closed
	wantState(t, m, id, StateDisconnected)
	g.down()
	wantState(t, m, id, StateOffline)
	g.up(t)
	wantState(t, m, id, StateOnline)
}

func TestSilentConnectionIsNoticed(t *testing.T) {
	_, g, m, id := behindGateway(t)
	m.keepAlive = 200 * time.Millisecond
	ch := changes(m)
	wantState(t, m, id, StateOnline)
	wantChange(t, ch, id)
	time.Sleep(5 * m.keepAlive)
	select {
	case <-ch:
		t.Fatal("a healthy connection was dropped")
	default:
	}
	g.frozen.Store(true)
	wantChange(t, ch, id)
}

func TestRefusedSignInIsToldFromAnUnreachableServer(t *testing.T) {
	ts, g, m, id := behindGateway(t)
	if err := m.SetSecret(id, "wrong"); err != nil {
		t.Fatal(err)
	}
	wantState(t, m, id, StateAuth)
	logins := ts.loginCount()
	g.down()
	wantState(t, m, id, StateOffline)
	g.up(t)
	wantState(t, m, id, StateAuth)
	if got := ts.loginCount(); got != logins {
		t.Errorf("the refused password was sent %d more times", got-logins)
	}
}

func TestDisconnect(t *testing.T) {
	ts, g, m, id := behindGateway(t)
	host, port, _ := net.SplitHostPort(ts.addr.String())
	other, err := m.Add(Server{Name: "other", Host: host, Port: int(atoi64(port)), User: "me", Auth: AuthPassword}, ts.password)
	if err != nil {
		t.Fatal(err)
	}
	st := wantState(t, m, other.ID, StateHostKey)
	if err := m.TrustHostKey(other.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	otherTerm, otherClosed := openShell(t, m, other.ID)
	_, first := openShell(t, m, id)
	_, second := openShell(t, m, id)
	client := m.conn(id).client

	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	for _, closed := range []<-chan error{first, second} {
		if err := <-closed; err != nil {
			t.Errorf("a shell ended by Disconnect reports %v", err)
		}
	}
	if err := client.Wait(); err == nil {
		t.Error("the connection is still open")
	}
	logins := ts.loginCount()
	wantState(t, m, id, StateDisconnected)
	// Unlike after a plain logout, a server that was away stays disconnected.
	g.down()
	wantState(t, m, id, StateDisconnected)
	g.up(t)
	wantState(t, m, id, StateDisconnected)
	if got := ts.loginCount(); got != logins {
		t.Errorf("signed in %d more times after the disconnect", got-logins)
	}

	wantState(t, m, other.ID, StateOnline)
	select {
	case <-otherClosed:
		t.Error("the shell on another server was closed")
	default:
	}
	m.StopTerminal(otherTerm)

	_, _ = openShell(t, m, id)
	wantState(t, m, id, StateOnline)
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	if st, _ := m.Check(t.Context(), id, true); st.State != StateOnline {
		t.Errorf("after checking again: %+v", st)
	}
	if list, _ := m.List(); len(list) != 2 {
		t.Errorf("servers = %+v", list)
	}
}

func TestDisconnectDuringACheckIsKept(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	wantState(t, m, id, StateOnline)
	// A first reading takes half a second to measure the CPU.
	m.ExpireReadings()
	got := make(chan Status, 1)
	go func() {
		st, _ := m.Check(t.Context(), id, false)
		got <- st
	}()
	time.Sleep(200 * time.Millisecond)
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	if st := <-got; st.State != StateDisconnected {
		t.Errorf("status = %+v", st)
	}
	wantState(t, m, id, StateDisconnected)
}

func TestDisconnectWaitsForATask(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	r, err := m.SaveRunbook(Runbook{Name: "wait", Script: "sleep 5"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.RunRunbook(t.Context(), r.ID, []string{id}); err != nil {
		t.Fatal(err)
	}
	if err := m.Disconnect(id); err == nil {
		t.Error("cut off a running task")
	}
}

func TestLastConnected(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if got := m.lastConnected(id); got != "" {
		t.Errorf("connected at %q before signing in", got)
	}
	at := wantState(t, m, id, StateOnline).LastConnectedAt
	if at == "" {
		t.Fatal("the sign-in was not noted")
	}
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	// It outlives both the connection and the app.
	if got := wantState(t, m, id, StateDisconnected).LastConnectedAt; got != at {
		t.Errorf("after disconnecting: %q, want %q", got, at)
	}
	if got := newManagerAt(m.dir).lastConnected(id); got != at {
		t.Errorf("after a restart: %q, want %q", got, at)
	}
	if err := m.Remove(id); err != nil {
		t.Fatal(err)
	}
	if got := newManagerAt(m.dir).lastConnected(id); got != "" {
		t.Errorf("a removed server keeps %q", got)
	}
}

func TestConnectedFrom(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	// The other end of the connection, as the server sees it.
	if got := wantState(t, m, id, StateOnline).ConnectedFrom; got != "127.0.0.1" {
		t.Errorf("connected from %q", got)
	}
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	if got := wantState(t, m, id, StateDisconnected).ConnectedFrom; got != "" {
		t.Errorf("still from %q after disconnecting", got)
	}
}
