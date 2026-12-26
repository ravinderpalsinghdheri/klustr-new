package servers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"sync/atomic"

	"golang.org/x/crypto/ssh"
)

// Link is an SSH connection that belongs to its caller alone. It signs in and
// checks host keys as a Manager does, but no Manager knows of it: monitoring,
// Disconnect and the shells in the Servers workspace never touch it.
type Link struct {
	client   *ssh.Client
	received *atomic.Int64
}

// SignInError is a failure that trying again cannot fix.
type SignInError struct {
	// State is StateAuth, StateHostKey or StateHostKeyChanged.
	State string
	// Needs is NeedsPassword or NeedsPassphrase when that would help.
	Needs   string
	HostKey HostKey
	Message string

	key ssh.PublicKey
}

func (e *SignInError) Error() string { return e.Message }

// Dial signs in to s, which does not have to be in any list.
func Dial(ctx context.Context, s Server, secret string) (*Link, error) {
	// A Manager for this one call, which holds nothing but the sign-in.
	m := &Manager{dir: defaultDir(), secrets: map[string]string{s.ID: secret}}
	c := &conn{}
	client, err := m.dial(ctx, s, c)
	var fatal *connectError
	if errors.As(err, &fatal) {
		return nil, &SignInError{State: fatal.state, Needs: fatal.needs, HostKey: fatal.hostKey, Message: fatal.msg, key: c.pendingKey}
	}
	if err != nil {
		return nil, err
	}
	return &Link{client: client, received: c.received}, nil
}

// Trust records the host key s presented, which the user has confirmed.
func (e *SignInError) Trust(s Server) error {
	if e.key == nil {
		return errors.New("there is no host key to confirm")
	}
	return (&Manager{dir: defaultDir()}).appendHostKey(address(s), e.key)
}

// Shell starts a login shell whose output goes to out.
func (l *Link) Shell(ctx context.Context, cols, rows uint16, out io.Writer) (*ssh.Session, io.Writer, error) {
	session, err := newSession(ctx, l.client)
	if err != nil {
		return nil, nil, fmt.Errorf("the server did not open a shell: %w", err)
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
		_ = session.Close()
		return nil, nil, err
	}
	return session, stdin, nil
}

// Ping waits for the server to answer a keepalive, which no shell notices.
func (l *Link) Ping() error {
	_, _, err := l.client.SendRequest("keepalive@openssh.com", true, nil)
	return err
}

// Received counts the bytes the server has sent.
func (l *Link) Received() int64 { return l.received.Load() }

func (l *Link) Close() error { return l.client.Close() }

// Normalize tidies and checks a server as saving it would.
func Normalize(s Server) (Server, error) { return normalizeServer(s) }

// SavedLogin returns a saved server and the secret typed for it in this run,
// "" when there is none. The secret is for Dial and must not reach the frontend.
func (m *Manager) SavedLogin(id string) (Server, string, error) {
	s, err := m.server(id)
	return s, m.secret(id), err
}

// maxLinkOutput bounds what one command may answer.
const maxLinkOutput = 8 << 20

type limitedBuffer struct{ bytes.Buffer }

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := maxLinkOutput - b.Len(); len(p) > room {
		_, _ = b.Buffer.Write(p[:max(0, room)])
		return len(p), nil
	}
	return b.Buffer.Write(p)
}

// Run executes command and returns what it printed. exit is its exit status.
func (l *Link) Run(ctx context.Context, command string) (stdout, stderr string, exit int, err error) {
	var out, errOut limitedBuffer
	exit, err = runOn(ctx, l.client, command, "", &out, &errOut)
	return out.String(), errOut.String(), exit, err
}

// DialTCP opens a connection from the server to addr, as ssh -L does.
func (l *Link) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	return l.client.DialContext(ctx, "tcp", addr)
}

// Gone is closed once the connection has ended.
func (l *Link) Gone() <-chan struct{} {
	gone := make(chan struct{})
	go func() {
		_ = l.client.Wait()
		close(gone)
	}()
	return gone
}
