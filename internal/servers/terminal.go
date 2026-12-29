package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"klustr/internal/audit"

	"golang.org/x/crypto/ssh"
)

// closeTimeout is how long a server gets to end a shell it was told to close
// before the connection is cut.
const closeTimeout = 5 * time.Second

// terminalSession is an interactive login shell on a server.
type terminalSession struct {
	serverID string
	session  *ssh.Session
	input    chan string
	cancel   context.CancelFunc
}

type terminalManager struct {
	mu       sync.Mutex
	sessions map[string]*terminalSession
	// opening counts the shells being opened, by server.
	opening map[string]int
	counter atomic.Uint64
}

func newTerminalManager() *terminalManager {
	return &terminalManager{sessions: map[string]*terminalSession{}, opening: map[string]int{}}
}

func (t *terminalManager) get(id string) *terminalSession {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.sessions[id]
}

// inUse must be called with t.mu held.
func (t *terminalManager) inUse(serverID string) bool {
	if t.opening[serverID] > 0 {
		return true
	}
	for _, s := range t.sessions {
		if s.serverID == serverID {
			return true
		}
	}
	return false
}

func (t *terminalManager) addOpening(serverID string, n int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.opening[serverID] += n; t.opening[serverID] == 0 {
		delete(t.opening, serverID)
	}
}

func (t *terminalManager) stopServer(serverID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, s := range t.sessions {
		if s.serverID == serverID {
			s.cancel()
		}
	}
}

func (t *terminalManager) stopAll() {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, s := range t.sessions {
		s.cancel()
	}
}

// OpenTerminal starts a login shell on a connection of its own, so ending or
// losing one leaves the others and the monitoring alone. It copies its output
// to out, which is closed before onClose runs. It refuses in read-only mode,
// since a shell can change anything.
func (m *Manager) OpenTerminal(ctx context.Context, id string, cols, rows uint16, out io.WriteCloser, onClose func(error)) (string, error) {
	s, err := m.writable(id)
	if err != nil {
		return "", err
	}
	m.terminals.addOpening(id, 1)
	defer m.terminals.addOpening(id, -1)
	// The server's shared connection comes first: it settles the host key and
	// the sign-in, and shows the server as connected.
	shared := m.conn(id)
	if _, _, err := m.connect(ctx, s); err != nil {
		return "", err
	}
	own := &conn{}
	began := time.Now()
	client, err := m.dial(ctx, s, own)
	if err != nil {
		m.recordFailure(s, audit.TypeTerminal, audit.ByUser, began, err)
		return "", err
	}
	record := m.recorder().Begin(m.AuditStart(s, audit.TypeTerminal, audit.ByUser, began))
	record.Connected(localIP(client))
	opened := false
	defer func() {
		if !opened {
			_ = client.Close()
			record.End("Signed in, but no shell was opened")
		}
	}()
	openCtx, cancelOpen := context.WithTimeout(ctx, handshakeTimeout)
	defer cancelOpen()
	session, err := newSession(openCtx, client)
	if err != nil {
		record.Event(audit.EventConnectFailed, "The server did not open a shell: "+err.Error())
		return "", fmt.Errorf("the server did not open a shell: %w", err)
	}
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}
	stdin, err := session.StdinPipe()
	if err == nil {
		session.Stdout, session.Stderr = out, out
		err = session.RequestPty("xterm-256color", int(rows), int(cols), ssh.TerminalModes{ssh.ECHO: 1})
	}
	if err == nil {
		err = session.Shell()
	}
	if err != nil {
		record.Event(audit.EventConnectFailed, "The shell could not start: "+err.Error())
		return "", err
	}
	opened = true
	record.Event(audit.EventTerminalOpened, fmt.Sprintf("Interactive shell opened (%dx%d)", cols, rows))

	ctx, cancel := context.WithCancel(ctx)
	t := m.terminals
	termID := fmt.Sprintf("ssh-%d", t.counter.Add(1))
	// Input is queued so a stalled connection cannot block the caller, and
	// keeps its order.
	sess := &terminalSession{serverID: id, session: session, input: make(chan string, 256), cancel: cancel}
	t.mu.Lock()
	t.sessions[termID] = sess
	t.mu.Unlock()
	ended := make(chan struct{})
	context.AfterFunc(ctx, func() {
		// Set first: on a stalled connection even the request to close blocks.
		force := time.AfterFunc(closeTimeout, func() { _ = client.Close() })
		defer force.Stop()
		_ = session.Close()
		<-ended
		_ = client.Close()
	})
	// A Disconnect that came while this one was signing in missed it.
	if shared.ended() {
		t.stopServer(id)
	}

	go func() {
		m.waitGone(client, own.received)
		_ = client.Close()
	}()
	go func() {
		for {
			select {
			case data := <-sess.input:
				if _, err := io.WriteString(stdin, data); err != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	go func() {
		err := session.Wait()
		close(ended)
		stopped := ctx.Err() != nil
		cancel()
		var exit *ssh.ExitError
		var missing *ssh.ExitMissingError
		t.mu.Lock()
		delete(t.sessions, termID)
		// Leaving the last shell with exit logs out of the server. Closing its tab
		// only ends the shell. Under the lock, so a shell opened right now is not
		// cut off.
		if !stopped && (err == nil || errors.As(err, &exit)) && !t.inUse(id) {
			m.logout(id)
		}
		t.mu.Unlock()
		_ = out.Close()
		record.Event(audit.EventTerminalClosed, terminalEnd(stopped, err))
		record.End(terminalEnd(stopped, err))
		switch {
		// A shell that ends is not an error, whatever its last command returned.
		case stopped, errors.As(err, &exit):
			err = nil
		case errors.As(err, &missing):
			err = errors.New("connection lost")
		}
		onClose(err)
	}()
	return termID, nil
}

func (m *Manager) TerminalInput(termID, data string) {
	if s := m.terminals.get(termID); s != nil {
		select {
		case s.input <- data:
		default:
			// The connection takes nothing any more; the shell is as good as gone.
			s.cancel()
		}
	}
}

func (m *Manager) ResizeTerminal(termID string, cols, rows uint16) {
	if s := m.terminals.get(termID); s != nil && cols > 0 && rows > 0 {
		// Off the caller's goroutine: the write blocks on a stalled connection.
		go func() { _ = s.session.WindowChange(int(rows), int(cols)) }()
	}
}

func (m *Manager) StopTerminal(termID string) {
	if s := m.terminals.get(termID); s != nil {
		s.cancel()
	}
}

// terminalEnd says why a terminal's shell ended, as far as SSH tells.
func terminalEnd(stopped bool, err error) string {
	var exit *ssh.ExitError
	switch {
	case stopped:
		return "Closed in Nemesis"
	case err == nil:
		return "The shell exited"
	case errors.As(err, &exit):
		return fmt.Sprintf("The shell exited with status %d", exit.ExitStatus())
	default:
		return "The connection was lost"
	}
}
