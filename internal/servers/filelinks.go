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

	LinkConnected    = "connected"
	LinkDisconnected = "disconnected"
	LinkFailed       = "failed"
	LinkCertificate  = "certificate"

	linkTimeout = 30 * time.Second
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

// SetFileLinkCallback registers cb to hear that a link ended. It must not block.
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

// OpenFileLink signs in, or signs in again. A refusal is part of the result,
// not an error. secret may be empty to use the one already in memory.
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
		l = &fileLink{}
		m.links[info.ID] = l
	}
	m.mu.Unlock()
	l.opening.Lock()
	defer l.opening.Unlock()

	l.mu.Lock()
	known := ""
	if l.info.account() == info.account() {
		known = l.secret
	}
	l.mu.Unlock()
	l.close()
	switch {
	case secret != "":
	case known != "":
		secret = known
	case login.Protocol == ProtocolSFTP:
		secret = m.secret(s.ID)
	}

	ctx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	next := &fileLink{secret: secret}
	if login.Protocol == ProtocolSFTP {
		s.Port = info.Port
		next.server = s
		m.openSFTPLink(ctx, next, &info)
	} else {
		openFTPLink(ctx, next, &info, login.Certificate)
	}
	l.mu.Lock()
	l.info, l.secret, l.conn, l.ftp, l.server, l.pending = info, secret, next.conn, next.ftp, next.server, next.pending
	if info.State == StateAuth {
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
	if info.State == LinkConnected {
		go m.watchLink(l, conn, ftp)
	}
	return info, nil
}

func (m *Manager) openSFTPLink(ctx context.Context, l *fileLink, info *FileLink) {
	// A Manager for this one call: signing in here must not change what the
	// saved server is signed in with.
	signIn := &Manager{dir: m.dir, secrets: map[string]string{l.server.ID: l.secret}}
	c := &conn{}
	client, err := signIn.dial(ctx, l.server, c)
	if err != nil {
		info.State, info.Problem = LinkFailed, err.Error()
		var fatal *connectError
		if errors.As(err, &fatal) {
			info.State, info.Needs, info.HostKey = fatal.state, fatal.needs, fatal.hostKey
			l.pending = c.pendingKey
		}
		return
	}
	c.client = client
	l.conn = c
	info.State, info.Address = LinkConnected, addressOf(client.RemoteAddr())
}

func addressOf(a net.Addr) string {
	if at, err := netip.ParseAddrPort(a.String()); err == nil {
		return at.Addr().Unmap().String()
	}
	return ""
}

// watchLink waits for the connection to end and says so, unless the user ended it.
func (m *Manager) watchLink(l *fileLink, c *conn, ftp *ftpLink) {
	if ftp != nil {
		ftp.waitGone(m.keepAlive)
	} else {
		c.mu.Lock()
		client, received := c.client, c.received
		c.mu.Unlock()
		if client == nil {
			return
		}
		m.waitGone(client, received)
		_ = client.Close()
	}
	l.mu.Lock()
	if l.info.State != LinkConnected || l.conn != c || l.ftp != ftp {
		l.mu.Unlock()
		return
	}
	l.info.State, l.info.Problem = LinkFailed, "The connection was lost"
	l.conn, l.ftp = nil, nil
	info := l.info
	l.mu.Unlock()
	m.mu.Lock()
	cb := m.onLink
	m.mu.Unlock()
	if cb != nil {
		cb(info)
	}
}

func (l *fileLink) close() {
	l.mu.Lock()
	c, ftp := l.conn, l.ftp
	l.conn, l.ftp, l.pending = nil, nil, nil
	l.info.State, l.info.Problem, l.info.Needs = LinkDisconnected, "", ""
	l.mu.Unlock()
	if c != nil {
		c.close()
	}
	if ftp != nil {
		ftp.close()
	}
}

// CloseFileLink ends the connection and nothing else on the server.
func (m *Manager) CloseFileLink(id string) (FileLink, error) {
	l := m.link(id)
	if l == nil {
		return FileLink{}, errNotConnected
	}
	l.opening.Lock()
	defer l.opening.Unlock()
	l.close()
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.info, nil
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
		l.close()
		l.mu.Lock()
		l.secret = ""
		l.mu.Unlock()
	}
}
