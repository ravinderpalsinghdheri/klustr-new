package servers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// Protocols of the file transfer window.
const (
	ProtocolSFTP = "sftp"
	// ProtocolFTPS starts in the clear and turns on TLS before signing in;
	// ProtocolFTPSImplicit is TLS from the first byte.
	ProtocolFTPS         = "ftps"
	ProtocolFTPSImplicit = "ftps-implicit"
	ProtocolFTP          = "ftp"

	LinkConnecting   = "connecting"
	LinkConnected    = "connected"
	LinkDisconnected = "disconnected"
	LinkFailed       = "failed"
	LinkCertificate  = "certificate"

	// linkTimeout bounds one attempt, and linkTries how many are made on their
	// own when the reason may pass.
	linkTimeout = 30 * time.Second
	linkTries   = 3
	// checkTimeout bounds what is looked up once connected.
	checkTimeout = 5 * time.Second
)

// FileLogin says how to reach the files of a saved server. What is left empty
// comes from the server itself.
type FileLogin struct {
	ServerID string `json:"serverId"`
	Protocol string `json:"protocol"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	// Certificate is the fingerprint of an FTPS certificate the user accepted
	// although no authority vouches for it.
	Certificate string `json:"certificate"`
}

// FileLink is the state of a connection used for files alone. Monitoring and
// shells have connections of their own and never notice it.
type FileLink struct {
	// ID stands for the server in every file and transfer call.
	ID       string `json:"id"`
	ServerID string `json:"serverId"`
	Protocol string `json:"protocol"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	// Address is the IP the connection was made to.
	Address string `json:"address"`
	// State is one of the Link constants, StateAuth, StateHostKey or
	// StateHostKeyChanged.
	State       string      `json:"state"`
	Problem     string      `json:"problem"`
	Needs       string      `json:"needs"`
	HostKey     HostKey     `json:"hostKey"`
	Certificate Certificate `json:"certificate"`
	// Try of Tries is under way while State is LinkConnecting. Again is set
	// when it is not the first connection of this run.
	Try   int  `json:"try"`
	Tries int  `json:"tries"`
	Again bool `json:"again"`
	// Failure is set after an attempt failed or the connection was lost, but
	// not when only a question to the user is open.
	Failure *LinkFailure `json:"failure"`
	// Notice is NoticeDiskFull or NoticeReadOnly on a server that is connected.
	Notice        string `json:"notice"`
	LastConnected string `json:"lastConnected"`
	// Revision grows with every change of any link.
	Revision int64 `json:"revision"`
}

// Certificate is what an FTPS server showed.
type Certificate struct {
	Fingerprint string `json:"fingerprint"`
	Subject     string `json:"subject"`
	Expires     string `json:"expires"`
}

type fileLink struct {
	// opening keeps two sign-ins for one link apart.
	opening sync.Mutex

	mu     sync.Mutex
	info   FileLink
	secret string
	conn   *conn
	ftp    *ftpLink
	// server and pending are what a host key is trusted for.
	server  Server
	pending ssh.PublicKey

	// run is the sign-in under way.
	run *linkRun
	// since is when the live connection was made.
	since time.Time
	// before is set once this link was connected or tried, and failures counts
	// the attempts since the last connection.
	before   bool
	failures int
	boot     string
}

// linkRun is one call that signs in. Another for the same login waits for it.
type linkRun struct {
	login  FileLogin
	cancel context.CancelFunc
	done   chan struct{}
}

func (l *fileLink) snapshot() FileLink {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.info
}

// abandon ends a sign-in that is under way.
func (l *fileLink) abandon() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.run != nil {
		l.run.cancel()
	}
}

// report makes the state of l known.
func (m *Manager) report(l *fileLink) FileLink {
	l.mu.Lock()
	l.info.Revision = m.linkRevision.Add(1)
	info := l.info
	l.mu.Unlock()
	m.mu.Lock()
	cb := m.onLink
	m.mu.Unlock()
	if cb != nil {
		cb(info)
	}
	return info
}

func linkID(serverID, protocol string) string {
	if protocol == ProtocolSFTP {
		return "sftp:" + serverID
	}
	return "ftp:" + serverID
}

func isLinkID(id string) bool { return strings.HasPrefix(id, "sftp:") || strings.HasPrefix(id, "ftp:") }

func (m *Manager) link(id string) *fileLink {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.links[id]
}

// liveLink returns what the link id is connected with: conn or ftp.
func (m *Manager) liveLink(id string) (*ssh.Client, *conn, *ftpLink, error) {
	l := m.link(id)
	if l == nil {
		return nil, nil, nil, errNotConnected
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.info.State != LinkConnected {
		return nil, nil, nil, errNotConnected
	}
	if l.ftp != nil {
		return nil, nil, l.ftp, nil
	}
	l.conn.mu.Lock()
	defer l.conn.mu.Unlock()
	if l.conn.client == nil {
		return nil, nil, nil, errNotConnected
	}
	return l.conn.client, l.conn, nil, nil
}

func (l FileLink) account() string {
	return fmt.Sprintf("%s@%s", l.User, net.JoinHostPort(l.Host, strconv.Itoa(l.Port)))
}

// account tells apart the accounts one link id may stand for over time.
func (m *Manager) account(id string) string {
	l := m.link(id)
	if l == nil {
		return ""
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.info.account()
}

// SetFileLinkCallback registers cb to hear how links change. It must not block.
func (m *Manager) SetFileLinkCallback(cb func(FileLink)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onLink = cb
}

func (m *Manager) FileLinks() []FileLink {
	m.mu.Lock()
	links := make([]*fileLink, 0, len(m.links))
	for _, l := range m.links {
		links = append(links, l)
	}
	m.mu.Unlock()
	out := make([]FileLink, 0, len(links))
	for _, l := range links {
		l.mu.Lock()
		out = append(out, l.info)
		l.mu.Unlock()
	}
	return out
}

func normalizeLogin(login FileLogin, s Server) (FileLink, error) {
	info := FileLink{
		ID: linkID(s.ID, login.Protocol), ServerID: s.ID, Protocol: login.Protocol,
		Host: strings.TrimSpace(login.Host), Port: login.Port, User: strings.TrimSpace(login.User),
	}
	if info.Host == "" || login.Protocol == ProtocolSFTP {
		info.Host = s.Host
	}
	if info.User == "" || login.Protocol == ProtocolSFTP {
		info.User = s.User
	}
	standard := 0
	switch login.Protocol {
	case ProtocolSFTP:
		standard = s.Port
	case ProtocolFTP, ProtocolFTPS:
		standard = 21
	case ProtocolFTPSImplicit:
		standard = 990
	default:
		return info, errors.New("this protocol is not supported")
	}
	if info.Port == 0 {
		info.Port = standard
	}
	if info.Port < 1 || info.Port > 65535 {
		return info, errors.New("the port must be between 1 and 65535")
	}
	if strings.ContainsAny(info.Host+info.User, " \t\r\n\x00") {
		return info, errors.New("the host and user cannot contain spaces")
	}
	return info, nil
}

// OpenFileLink signs in, or signs in again on a fresh connection. A refusal is
// part of the result, not an error. secret may be empty to use the one already
// in memory. What may pass is tried again a few times, waiting longer each time.
func (m *Manager) OpenFileLink(ctx context.Context, login FileLogin, secret string) (FileLink, error) {
	s, err := m.server(login.ServerID)
	if err != nil {
		return FileLink{}, err
	}
	info, err := normalizeLogin(login, s)
	if err != nil {
		return info, err
	}
	m.mu.Lock()
	l := m.links[info.ID]
	if l == nil {
		l = &fileLink{info: info}
		l.info.State = LinkDisconnected
		m.links[info.ID] = l
	}
	m.mu.Unlock()

	l.mu.Lock()
	if other := l.run; other != nil {
		if other.login == login && secret == "" {
			l.mu.Unlock()
			<-other.done
			return l.snapshot(), nil
		}
		other.cancel()
	}
	ctx, cancel := context.WithCancel(ctx)
	run := &linkRun{login: login, cancel: cancel, done: make(chan struct{})}
	l.run = run
	l.mu.Unlock()
	defer func() {
		cancel()
		l.mu.Lock()
		if l.run == run {
			l.run = nil
		}
		l.mu.Unlock()
		close(run.done)
	}()
	l.opening.Lock()
	defer l.opening.Unlock()

	l.mu.Lock()
	known := ""
	if l.info.account() == info.account() {
		known = l.secret
	}
	info.Again = l.before
	l.mu.Unlock()
	m.endLink(l, "Closed to connect again")
	switch {
	case secret != "":
	case known != "":
		secret = known
	case login.Protocol == ProtocolSFTP:
		secret = m.secret(s.ID)
	}
	info.LastConnected = m.history.lastConnected(s.ID, info.Protocol)

	s.Port = info.Port
	var next *fileLink
	result := info
	for try := 1; ; try++ {
		result = info
		result.State, result.Try, result.Tries = LinkConnecting, try, linkTries
		l.mu.Lock()
		l.info = result
		l.mu.Unlock()
		m.report(l)
		next = &fileLink{secret: secret, server: s}
		category := m.tryLink(ctx, l, next, &result, login.Certificate)
		// A refused sign-in is not repeated, whatever the reason was.
		if ctx.Err() != nil || result.State != LinkFailed || !passes(category) || try == linkTries {
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(m.linkRetry << (try - 1)):
			continue
		}
		break
	}
	if ctx.Err() != nil {
		// The user gave up on it, which is not a failure.
		next.close()
		next = &fileLink{secret: secret, server: s}
		result = info
		result.State = LinkDisconnected
	}
	result.Try, result.Tries = 0, 0
	if result.Failure != nil && result.Failure.Category == FailShutdown {
		// Another password would not help.
		result.State, result.Needs = LinkFailed, ""
	}

	at := time.Now()
	l.mu.Lock()
	rebooted := next.boot != "" && l.boot != "" && next.boot != l.boot
	if next.boot != "" {
		l.boot = next.boot
	}
	if result.State == LinkConnected {
		result.LastConnected = stamp(at)
		l.since, l.failures = at, 0
	}
	l.before = l.before || result.State == LinkConnected || result.Failure != nil
	l.info, l.secret, l.conn, l.ftp, l.server, l.pending = result, secret, next.conn, next.ftp, next.server, next.pending
	if result.State == StateAuth {
		// A secret that was refused is not tried again on its own.
		l.secret = ""
	}
	conn, ftp := l.conn, l.ftp
	l.mu.Unlock()

	m.mu.Lock()
	current := m.links[info.ID] == l
	m.mu.Unlock()
	if !current {
		l.close()
		return info, errors.New("this server is no longer in the list")
	}
	event := func(first, again string) string {
		if info.Again {
			return again
		}
		return first
	}
	switch {
	case result.State == LinkConnected && rebooted:
		m.note(result, event(EventConnected, EventReconnected), FailShutdown, "The server was restarted since the last connection", at, time.Time{})
	case result.State == LinkConnected:
		m.note(result, event(EventConnected, EventReconnected), "", "", at, time.Time{})
	case result.Failure != nil:
		m.note(result, event(EventConnectFailed, EventReconnectFailed), result.Failure.Category, result.Failure.Detail, at, time.Time{})
	}
	if result.State == LinkConnected {
		go m.watchLink(l, conn, ftp)
	}
	return m.report(l), nil
}

// tryLink signs in once, into next and info, and names the reason when that
// failed. A question to the user is no failure.
func (m *Manager) tryLink(ctx context.Context, l, next *fileLink, info *FileLink, certificate string) string {
	ctx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	var err error
	said := ""
	if info.Protocol == ProtocolSFTP {
		said, err = m.openSFTPLink(ctx, next, info)
	} else {
		err = openFTPLink(ctx, next, info, certificate)
	}
	if err == nil {
		return ""
	}
	if ctx.Err() != nil {
		// Whatever the call that was cut off says about it.
		err = errTooSlow
	}
	failure := &LinkFailure{Category: diagnose(err, said), Detail: exact(err, said, next.secret), At: now()}
	l.mu.Lock()
	l.failures++
	failure.Attempt = l.failures
	l.mu.Unlock()
	info.Failure = failure
	return failure.Category
}

// openSFTPLink is connected only once the server also serves files. said is
// what it told in plain words.
func (m *Manager) openSFTPLink(ctx context.Context, l *fileLink, info *FileLink) (said string, err error) {
	// A Manager for this one call: signing in here must not change what the
	// saved server is signed in with.
	signIn := &Manager{dir: m.dir, secrets: map[string]string{l.server.ID: l.secret}}
	var opening *openingConn
	stop := func() bool { return true }
	banner := ""
	c := &conn{
		opened: func(raw net.Conn) net.Conn {
			opening = &openingConn{Conn: raw}
			// The handshake takes no context.
			stop = context.AfterFunc(ctx, func() { _ = raw.Close() })
			return opening
		},
		banner: func(message string) { banner = message },
	}
	client, err := signIn.dial(ctx, l.server, c)
	stop()
	if err != nil {
		if opening != nil {
			said = opening.said()
		}
		if said == "" && diagnose(errors.New(banner), "") != FailUnknown {
			// Most banners are only a greeting.
			said = banner
		}
		info.State, info.Problem = LinkFailed, err.Error()
		var fatal *connectError
		if errors.As(err, &fatal) {
			info.State, info.Needs, info.HostKey = fatal.state, fatal.needs, fatal.hostKey
			l.pending = c.pendingKey
			if fatal.state == StateHostKey || fatal.needs != "" && l.secret == "" && fatal.cause == nil {
				return "", nil
			}
		}
		return said, err
	}
	files, err := openSFTP(ctx, client)
	if err != nil {
		if errors.Is(err, errNoSFTP) && !alive(client, c.received, aliveTimeout) {
			err = errConnectionLost
		}
		_ = client.Close()
		info.State, info.Problem = LinkFailed, err.Error()
		return "", err
	}
	c.client = client
	c.shareLocked(files, client)
	l.conn = c
	info.State, info.Address = LinkConnected, addressOf(client.RemoteAddr())
	type facts struct{ boot, notice string }
	checks, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	known, _ := withTimeout(checks, func() (facts, error) {
		f := facts{boot: bootID(files)}
		if home, err := files.RealPath("."); err == nil {
			f.notice = storageNotice(storageProblem(files, home))
		}
		return f, nil
	})
	l.boot, info.Notice = known.boot, known.notice
	return "", nil
}

func addressOf(a net.Addr) string {
	if at, err := netip.ParseAddrPort(a.String()); err == nil {
		return at.Addr().Unmap().String()
	}
	return ""
}

// watchLink waits for the connection to end and says why, unless the user ended it.
func (m *Manager) watchLink(l *fileLink, c *conn, ftp *ftpLink) {
	cause := errSilent
	if ftp != nil {
		ftp.waitGone(m.keepAlive)
		if err := ftp.reason(); err != nil {
			cause = err
		}
	} else {
		c.mu.Lock()
		client, received := c.client, c.received
		c.mu.Unlock()
		if client == nil {
			return
		}
		m.waitGone(client, received)
		_ = client.Close()
		// Closed here means that it was still open, only silent.
		if err := client.Wait(); err != nil && !errors.Is(err, net.ErrClosed) {
			cause = err
		}
	}
	at := time.Now()
	l.mu.Lock()
	if l.info.State != LinkConnected || l.conn != c || l.ftp != ftp {
		l.mu.Unlock()
		return
	}
	failure := &LinkFailure{Category: diagnose(cause, ""), Detail: "The connection was lost: " + exact(cause, "", l.secret), At: stamp(at)}
	since := l.since
	l.info.State, l.info.Problem, l.info.Failure = LinkFailed, "The connection was lost", failure
	l.conn, l.ftp = nil, nil
	info := l.info
	l.mu.Unlock()
	if ftp == nil {
		// Closes the channel for browsing too.
		c.close()
	}
	m.report(l)

	// Known at once is only how it ended. Whether the port still answers may
	// tell the reason.
	if failure.Category == FailUnknown || failure.Category == FailTimeout {
		ctx, cancel := context.WithTimeout(context.Background(), aliveTimeout)
		probe := reachable(ctx, Server{Host: info.Host, Port: info.Port})
		cancel()
		if probe != nil {
			better := *failure
			better.Category, better.Detail = diagnose(probe, ""), failure.Detail+". Then: "+probe.Error()
			l.mu.Lock()
			still := l.info.Failure == failure
			if still {
				l.info.Failure = &better
			}
			l.mu.Unlock()
			failure = &better
			if still {
				m.report(l)
			}
		}
	}
	m.note(info, EventLost, failure.Category, failure.Detail, at, since)
}

// endLink closes a link on purpose. Its copies are paused first.
func (m *Manager) endLink(l *fileLink, reason string) {
	info := l.snapshot()
	if info.State == LinkConnected {
		m.stopTransfersOf(info.ID)
	}
	l.mu.Lock()
	// It may have been lost meanwhile.
	info, since := l.info, l.since
	l.mu.Unlock()
	l.close()
	if info.State == LinkConnected {
		m.note(info, EventDisconnected, "", reason, time.Now(), since)
	}
}

func (l *fileLink) close() {
	l.mu.Lock()
	c, ftp := l.conn, l.ftp
	l.conn, l.ftp, l.pending = nil, nil, nil
	l.info.State, l.info.Problem, l.info.Needs, l.info.Notice, l.info.Failure = LinkDisconnected, "", "", "", nil
	l.mu.Unlock()
	if c != nil {
		c.close()
	}
	if ftp != nil {
		ftp.close()
	}
}

// CloseFileLink ends the connection, or the attempt to make one, and nothing
// else on the server. What was typed to sign in is kept.
func (m *Manager) CloseFileLink(id string) (FileLink, error) {
	l := m.link(id)
	if l == nil {
		return FileLink{}, errNotConnected
	}
	l.abandon()
	l.opening.Lock()
	defer l.opening.Unlock()
	m.endLink(l, "Closed by you")
	return m.report(l), nil
}

// TrustFileLinkHostKey records the SSH host key the last sign-in was shown.
func (m *Manager) TrustFileLinkHostKey(id, fingerprint string) error {
	l := m.link(id)
	if l == nil {
		return errNotConnected
	}
	l.mu.Lock()
	key, s := l.pending, l.server
	l.mu.Unlock()
	if key == nil || ssh.FingerprintSHA256(key) != fingerprint {
		return errors.New("the server's host key changed meanwhile, connect again")
	}
	return m.appendHostKey(address(s), key)
}

// dropAllLinks also ends those of the other windows.
func (m *Manager) dropAllLinks(serverID string) {
	m.dropLinks(serverID)
	for _, s := range m.allSiblings() {
		s.dropLinks(serverID)
	}
}

// dropLinks closes and forgets the links of a server, or of all with "".
func (m *Manager) dropLinks(serverID string) {
	m.mu.Lock()
	var gone []*fileLink
	for id, l := range m.links {
		if serverID == "" || id == linkID(serverID, ProtocolSFTP) || id == linkID(serverID, ProtocolFTP) {
			gone = append(gone, l)
			delete(m.links, id)
		}
	}
	m.mu.Unlock()
	for _, l := range gone {
		l.abandon()
		m.endLink(l, "The app was closed or the server changed")
		l.mu.Lock()
		l.secret = ""
		l.mu.Unlock()
	}
}
