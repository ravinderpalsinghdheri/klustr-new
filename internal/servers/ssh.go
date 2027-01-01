package servers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"klustr/internal/audit"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

const (
	dialTimeout      = 10 * time.Second
	handshakeTimeout = 20 * time.Second
	aliveTimeout     = 5 * time.Second
	keepAlive        = 10 * time.Second
	maxOutput        = 4 << 20

	platformLinux   = "linux"
	platformWindows = "windows"

	NeedsPassword   = "password"
	NeedsPassphrase = "passphrase"
)

// HostKey is the key a server presented and nobody has vouched for yet.
type HostKey struct {
	Type        string `json:"type"`
	Fingerprint string `json:"fingerprint"`
}

// connectError is a failure that trying again cannot fix. The connection stays
// blocked on it until the user acts: repeating a refused password locks
// accounts and trips fail2ban.
type connectError struct {
	state   string
	needs   string
	hostKey HostKey
	msg     string
	// cause is what the server answered, if it was asked at all.
	cause error
}

func (e *connectError) Error() string { return e.msg }

type conn struct {
	mu       sync.Mutex
	client   *ssh.Client
	platform string
	// fingerprint is the host key the live connection was made with.
	fingerprint string
	blocked     *connectError
	pendingKey  ssh.PublicKey
	closed      bool
	// loggedOut is set when the user ends the last shell, and keeps the
	// background checks from signing straight back in.
	loggedOut bool
	// held is set by Disconnect: nothing touches the server until the user
	// connects again. It implies loggedOut.
	held bool
	// audit records the live connection.
	audit *audit.Session
	// received counts the bytes the live connection has brought in.
	received *atomic.Int64
	// opened, when set, sees the raw connection before SSH begins, and banner
	// what the server tells before the sign-in.
	opened func(net.Conn) net.Conn
	banner func(string)

	// last is the reading the next check builds on.
	last *reading

	// files is the SFTP channel browsing shares, open on filesOn.
	filesMu sync.Mutex
	files   *sftp.Client
	filesOn *ssh.Client

	// owners are the account names learned over ownersFrom.
	ownersMu   sync.Mutex
	owners     ownerNames
	ownersFrom *ssh.Client
}

// countingConn tells a connection that is only busy from a dead one: on a link
// filled by a file transfer a keepalive answer is late, but data keeps coming.
type countingConn struct {
	net.Conn
	received *atomic.Int64
}

func (c countingConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.received.Add(int64(n))
	return n, err
}

func (c *conn) traffic() *atomic.Int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.received
}

// background marks a call the user did not ask for, which must not sign in to
// a server they logged out of.
type background struct{}

// userAsked marks a background call the user started, such as a retry.
type userAsked struct{}

var errLoggedOut = errors.New("logged out")

func (c *conn) unblock() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.blocked, c.loggedOut, c.held = nil, false, false
}

// retry lets the next check sign in after a refusal, unless the user ended the
// connection.
func (c *conn) retry() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.blocked = nil
}

func (c *conn) isLoggedOut() (loggedOut, held bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.loggedOut, c.held
}

// ended reports whether the user disconnected, changed or removed the server.
func (c *conn) ended() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.held || c.closed
}

func (c *conn) close() { c.closeFor("The server was changed or removed") }

func (c *conn) closeFor(reason string) {
	c.mu.Lock()
	client := c.client
	c.client = nil
	c.closed = true
	c.mu.Unlock()
	if client != nil {
		_ = client.Close()
	}
	c.endAudit(reason)
}

// drop forgets client if it is still the current one, so the next call dials.
func (c *conn) drop(client *ssh.Client) bool {
	c.mu.Lock()
	current := c.client == client
	if current {
		c.client = nil
	}
	c.mu.Unlock()
	_ = client.Close()
	if current {
		c.endAudit("The connection was lost: the server stopped answering or closed it")
	}
	return current
}

// lost drops a connection that no longer answers.
func (m *Manager) lost(id string, c *conn, client *ssh.Client) {
	if c.drop(client) {
		m.connectionChanged(id)
	}
}

// logout closes the server's own connection because the user ended the last
// shell on it.
func (m *Manager) logout(id string) {
	if _, err := m.server(id); err != nil || m.busy(id) {
		return
	}
	c := m.conn(id)
	c.mu.Lock()
	client := c.client
	if client != nil {
		c.client, c.loggedOut = nil, true
	}
	c.mu.Unlock()
	if client != nil {
		_ = client.Close()
		c.endAudit("Signed out: the last shell on the server was closed")
		m.connectionChanged(id)
	}
}

// Disconnect ends every shell on a server and closes its connection. The saved
// server, its key and its password for this run stay, so it can be connected
// to again.
func (m *Manager) Disconnect(id string) error {
	if _, err := m.server(id); err != nil {
		return err
	}
	if m.busy(id) {
		return errors.New("a task is still running on this server; wait for it to finish or cancel it first")
	}
	c := m.conn(id)
	c.mu.Lock()
	client := c.client
	c.client, c.loggedOut, c.held = nil, true, true
	c.mu.Unlock()
	m.terminals.stopServer(id)
	if client != nil {
		_ = client.Close()
	}
	c.endAudit("Disconnected by the user")
	m.connectionChanged(id)
	return nil
}

// watch notices a connection that died without a word, such as a server that
// lost power.
func (m *Manager) watch(id string, c *conn, client *ssh.Client, received *atomic.Int64) {
	m.waitGone(client, received)
	m.lost(id, c, client)
}

// waitGone returns once client is closed or no longer answers. One missed
// answer may only be a slow network.
func (m *Manager) waitGone(client *ssh.Client, received *atomic.Int64) {
	gone := make(chan struct{})
	go func() {
		_ = client.Wait()
		close(gone)
	}()
	tick := time.NewTicker(m.keepAlive)
	defer tick.Stop()
	for missed := 0; missed < 2; {
		select {
		case <-gone:
			return
		case <-tick.C:
			if alive(client, received, min(aliveTimeout, m.keepAlive)) {
				missed = 0
			} else {
				missed++
			}
		}
	}
}

// reachable reports whether the SSH port of s takes connections, without
// signing in.
func reachable(ctx context.Context, s Server) error {
	dialer := net.Dialer{Timeout: aliveTimeout}
	raw, err := dialer.DialContext(ctx, "tcp", address(s))
	if err != nil {
		return fmt.Errorf("no connection to %s: %w", address(s), err)
	}
	return raw.Close()
}

func address(s Server) string { return net.JoinHostPort(s.Host, strconv.Itoa(s.Port)) }

func expandHome(path string) string {
	if rest, ok := strings.CutPrefix(path, "~"); ok && (rest == "" || rest[0] == '/' || rest[0] == '\\') {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, rest)
		}
	}
	return path
}

func dialAgent() (io.ReadWriteCloser, error) {
	sock := os.Getenv("SSH_AUTH_SOCK")
	if runtime.GOOS == "windows" {
		if sock == "" {
			sock = `\\.\pipe\openssh-ssh-agent`
		}
		return os.OpenFile(sock, os.O_RDWR, 0)
	}
	if sock == "" {
		return nil, errors.New("no SSH agent is running")
	}
	return net.DialTimeout("unix", sock, aliveTimeout)
}

// authMethod returns how to sign in, and a function to call once signed in.
// used is told the public half of a private key file.
func authMethod(s Server, secret string, used func(ssh.PublicKey)) ([]ssh.AuthMethod, func(), error) {
	done := func() {}
	switch s.Auth {
	case AuthPassword:
		if secret == "" {
			return nil, done, &connectError{state: StateAuth, needs: NeedsPassword, msg: "Enter the password for " + s.User}
		}
		return []ssh.AuthMethod{
			ssh.Password(secret),
			ssh.KeyboardInteractive(func(_, _ string, questions []string, echos []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					// Only a hidden prompt is a password prompt, and a second
					// one asks for something else, such as a one-time code.
					if echos[i] || i > 0 {
						return nil, errors.New("the server asks for more than a password")
					}
					answers[i] = secret
				}
				return answers, nil
			}),
		}, done, nil
	case AuthAgent:
		sock, err := dialAgent()
		if err != nil {
			return nil, done, &connectError{state: StateAuth, msg: "SSH agent: " + err.Error()}
		}
		return []ssh.AuthMethod{ssh.PublicKeysCallback(agent.NewClient(sock).Signers)}, func() { _ = sock.Close() }, nil
	default:
		if s.NeedsSignIn() {
			return nil, done, &connectError{state: StateAuth, msg: ErrNoKey.Error()}
		}
		raw, err := os.ReadFile(expandHome(s.KeyPath))
		if err != nil {
			return nil, done, &connectError{state: StateAuth, msg: "Private key: " + err.Error()}
		}
		signer, err := ssh.ParsePrivateKey(raw)
		var locked *ssh.PassphraseMissingError
		if errors.As(err, &locked) {
			if locked.PublicKey != nil {
				used(locked.PublicKey)
			}
			if secret == "" {
				return nil, done, &connectError{state: StateAuth, needs: NeedsPassphrase, msg: "Enter the passphrase for the private key"}
			}
			if signer, err = ssh.ParsePrivateKeyWithPassphrase(raw, []byte(secret)); err != nil {
				return nil, done, &connectError{state: StateAuth, needs: NeedsPassphrase, msg: "The passphrase does not open the private key"}
			}
		}
		if err != nil {
			return nil, done, &connectError{state: StateAuth, msg: "Private key: " + err.Error()}
		}
		used(signer.PublicKey())
		if s.CertPath != "" {
			if signer, err = certSigner(expandHome(s.CertPath), signer); err != nil {
				return nil, done, &connectError{state: StateAuth, msg: "Certificate: " + err.Error()}
			}
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, done, nil
	}
}

// connect returns the live client for s, dialing when there is none.
func (m *Manager) connect(ctx context.Context, s Server) (*ssh.Client, string, error) {
	c := m.conn(s.ID)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, "", errors.New("the server was changed or removed")
	}
	if c.client != nil {
		return c.client, c.platform, nil
	}
	if c.loggedOut && ctx.Value(background{}) != nil {
		return nil, "", errLoggedOut
	}
	if c.blocked != nil {
		return nil, "", c.blocked
	}
	by := audit.ByUser
	if ctx.Value(background{}) != nil && ctx.Value(userAsked{}) == nil {
		by = audit.ByBackground
	}
	began := time.Now()
	client, err := m.dial(ctx, s, c)
	if err != nil {
		var fatal *connectError
		if errors.As(err, &fatal) {
			c.blocked = fatal
		}
		// A background check retries an unreachable server on every round;
		// only a refusal, which blocks further tries, is recorded from it.
		if fatal != nil || by == audit.ByUser {
			m.recordFailure(s, audit.TypeShared, by, began, err)
		}
		return nil, "", err
	}
	sess := m.recorder().Begin(m.AuditStart(s, audit.TypeShared, by, began))
	sess.Connected(localIP(client))
	platform, err := detectPlatform(ctx, client)
	if err != nil {
		_ = client.Close()
		sess.End("Signed in, but the platform could not be detected: " + err.Error())
		return nil, "", err
	}
	c.client, c.platform, c.loggedOut, c.held = client, platform, false, false
	c.audit = sess
	go m.watch(s.ID, c, client, c.received)
	m.noteConnected(s.ID)
	m.connectionChanged(s.ID)
	return client, platform, nil
}

func (m *Manager) dial(ctx context.Context, s Server, c *conn) (*ssh.Client, error) {
	var public ssh.PublicKey
	methods, done, err := authMethod(s, m.secret(s.ID), func(key ssh.PublicKey) { public = key })
	defer done()
	if err != nil {
		var fatal *connectError
		// A passphrase still to be typed is a question, not a failure.
		if errors.As(err, &fatal) && (fatal.needs == "" || m.secret(s.ID) != "") && !s.NeedsSignIn() {
			m.noteSignIn(s, public, err)
		}
		return nil, err
	}
	addr := address(s)
	callbacks := m.hostKeyCallbacks()
	var keyErr *connectError
	cfg := &ssh.ClientConfig{
		User:              s.User,
		Auth:              methods,
		HostKeyAlgorithms: hostKeyAlgorithms(callbacks, addr),
		Timeout:           dialTimeout,
		HostKeyCallback: func(_ string, remote net.Addr, key ssh.PublicKey) error {
			fingerprint := ssh.FingerprintSHA256(key)
			c.fingerprint = fingerprint
			offered := HostKey{Type: key.Type(), Fingerprint: fingerprint}
			verdict := checkHostKey(callbacks, addr, remote, key)
			m.noteHostKey(addr, offered, verdict)
			switch verdict {
			case hostKeyTrusted:
				return nil
			case hostKeyChanged:
				keyErr = &connectError{state: StateHostKeyChanged, hostKey: offered,
					msg: "The server's host key is not the one on record. It was reinstalled, or something is impersonating it."}
			default:
				c.pendingKey = key
				keyErr = &connectError{state: StateHostKey, hostKey: offered, msg: "First connection: confirm the server's host key"}
			}
			return keyErr
		},
	}
	dialer := net.Dialer{Timeout: dialTimeout}
	raw, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("no connection to %s: %w", addr, err)
	}
	if c.opened != nil {
		raw = c.opened(raw)
	}
	if c.banner != nil {
		cfg.BannerCallback = func(message string) error { c.banner(message); return nil }
	}
	_ = raw.SetDeadline(time.Now().Add(handshakeTimeout))
	received := &atomic.Int64{}
	sc, chans, reqs, err := ssh.NewClientConn(countingConn{raw, received}, addr, cfg)
	if err != nil {
		_ = raw.Close()
		if keyErr != nil {
			return nil, keyErr
		}
		if strings.Contains(err.Error(), "unable to authenticate") {
			refused := &connectError{state: StateAuth, msg: fmt.Sprintf("The server refused to sign in %s", s.User), cause: err}
			if s.Auth == AuthPassword {
				refused.needs = NeedsPassword
			}
			m.noteSignIn(s, public, refused)
			return nil, refused
		}
		return nil, err
	}
	_ = raw.SetDeadline(time.Time{})
	m.noteSignIn(s, public, nil)
	c.received = received
	return ssh.NewClient(sc, chans, reqs), nil
}

// TrustHostKey records the key the server last presented. The caller passes
// the fingerprint the user confirmed, so a key that changed in between is not
// trusted by accident.
func (m *Manager) TrustHostKey(id, fingerprint string) error {
	s, err := m.server(id)
	if err != nil {
		return err
	}
	c := m.conn(id)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pendingKey == nil || ssh.FingerprintSHA256(c.pendingKey) != fingerprint {
		return errors.New("the server presented another key; check again")
	}
	if err := m.appendHostKey(address(s), c.pendingKey); err != nil {
		return err
	}
	c.pendingKey, c.blocked = nil, nil
	return nil
}

// ForgetHostKey drops the host key Klustr stored, so the next connection asks
// again. A key in the user's own known_hosts is left alone.
func (m *Manager) ForgetHostKey(id string) error {
	s, err := m.server(id)
	if err != nil {
		return err
	}
	dropped, err := m.dropHostKeys(address(s))
	if err != nil {
		return err
	}
	if !dropped {
		return fmt.Errorf("the key is in your own known_hosts file; remove it with: ssh-keygen -R %s", shellQuote(knownHostsName(s)))
	}
	m.keyLog().forgetHost(address(s))
	c := m.conn(id)
	c.mu.Lock()
	client := c.client
	c.client, c.blocked = nil, nil
	c.mu.Unlock()
	m.terminals.stopServer(id)
	if client != nil {
		_ = client.Close()
	}
	c.endAudit("The host key was forgotten by the user")
	return nil
}

func knownHostsName(s Server) string {
	if s.Port == 22 {
		return s.Host
	}
	return "[" + s.Host + "]:" + strconv.Itoa(s.Port)
}

type result struct {
	stdout string
	stderr string
	exit   int
}

// problem describes a failed command by what it printed.
func (r result) problem() error {
	text := strings.TrimSpace(r.stderr)
	if text == "" {
		text = strings.TrimSpace(r.stdout)
	}
	if text == "" {
		return fmt.Errorf("the command failed with exit code %d", r.exit)
	}
	const limit = 2000
	if len(text) > limit {
		text = strings.ToValidUTF8(text[len(text)-limit:], "")
	}
	return errors.New(text)
}

// cappedBuffer keeps the first maxOutput bytes and swallows the rest, so a
// runaway command cannot fill memory.
type cappedBuffer struct{ bytes.Buffer }

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if room := maxOutput - b.Len(); room > 0 {
		b.Buffer.Write(p[:min(room, len(p))])
	}
	return len(p), nil
}

// newSession opens a channel without outliving ctx: on a dead network the
// request would otherwise wait for TCP to give up.
func newSession(ctx context.Context, client *ssh.Client) (*ssh.Session, error) {
	type opened struct {
		s   *ssh.Session
		err error
	}
	ch := make(chan opened, 1)
	go func() {
		s, err := client.NewSession()
		ch <- opened{s, err}
	}()
	select {
	case o := <-ch:
		return o.s, o.err
	case <-ctx.Done():
		go func() {
			if o := <-ch; o.s != nil {
				_ = o.s.Close()
			}
		}()
		return nil, ctx.Err()
	}
}

func runOn(ctx context.Context, client *ssh.Client, command, stdin string, stdout, stderr io.Writer) (int, error) {
	session, err := newSession(ctx, client)
	if err != nil {
		return 0, err
	}
	defer session.Close()
	session.Stdin = strings.NewReader(stdin)
	session.Stdout, session.Stderr = stdout, stderr
	if err := session.Start(command); err != nil {
		return 0, err
	}
	done := make(chan error, 1)
	go func() { done <- session.Wait() }()
	select {
	case err = <-done:
	case <-ctx.Done():
		_ = session.Signal(ssh.SIGTERM)
		_ = session.Close()
		return 0, ctx.Err()
	}
	var exit *ssh.ExitError
	if errors.As(err, &exit) {
		return exit.ExitStatus(), nil
	}
	return 0, err
}

func alive(client *ssh.Client, received *atomic.Int64, timeout time.Duration) bool {
	before := received.Load()
	ch := make(chan error, 1)
	go func() {
		_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
		ch <- err
	}()
	select {
	case err := <-ch:
		return err == nil
	case <-time.After(timeout):
		return received.Load() != before
	}
}

// stream runs command on s and copies its output as it arrives.
func (m *Manager) stream(ctx context.Context, s Server, build func(platform string) (command, stdin string, err error), stdout, stderr io.Writer) (int, error) {
	client, platform, err := m.connect(ctx, s)
	if err != nil {
		return 0, err
	}
	received := m.conn(s.ID).traffic()
	command, stdin, err := build(platform)
	if err != nil {
		return 0, err
	}
	exit, err := runOn(ctx, client, command, stdin, stdout, stderr)
	// A slow command and a dead connection both end in a timeout. Only the
	// second may take the connection, and the shells on it, down.
	if err != nil && received != nil && !alive(client, received, aliveTimeout) {
		m.lost(s.ID, m.conn(s.ID), client)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		err = errors.New("the server took too long to answer")
	}
	return exit, err
}

func (m *Manager) run(ctx context.Context, s Server, build func(platform string) (command, stdin string, err error)) (result, error) {
	var out, errOut cappedBuffer
	exit, err := m.stream(ctx, s, build, &out, &errOut)
	return result{
		stdout: strings.ToValidUTF8(out.String(), "\uFFFD"),
		stderr: strings.ToValidUTF8(errOut.String(), "\uFFFD"),
		exit:   exit,
	}, err
}

func detectPlatform(ctx context.Context, client *ssh.Client) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	var out cappedBuffer
	exit, err := runOn(ctx, client, "uname -s", "", &out, io.Discard)
	if err != nil {
		return "", fmt.Errorf("connected, but the server does not run commands: %w", err)
	}
	return platformFrom(exit, out.String()), nil
}

func platformFrom(exit int, uname string) string {
	name := strings.ToLower(strings.TrimSpace(uname))
	switch {
	// Windows has no uname, except the one Git for Windows brings.
	case exit != 0 || name == "", strings.HasPrefix(name, "mingw"), strings.HasPrefix(name, "msys"), strings.HasPrefix(name, "cygwin"):
		return platformWindows
	default:
		return name
	}
}
