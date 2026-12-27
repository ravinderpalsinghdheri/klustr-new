package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"slices"
	"strings"
	"sync"
	"syscall"

	"github.com/jlaffaye/ftp"
	"github.com/pkg/sftp"
)

// Why a file connection failed or ended. Only what an error or a check proves
// is named; the rest is FailUnknown.
const (
	FailNetwork     = "network"
	FailTimeout     = "timeout"
	FailRefused     = "refused"
	FailUnreachable = "unreachable"
	FailAuth        = "auth"
	FailHostKey     = "hostkey"
	FailSFTP        = "sftp"
	FailReset       = "reset"
	FailShutdown    = "shutdown"
	FailDNS         = "dns"
	FailTooMany     = "too-many"
	FailUnknown     = "unknown"

	// What is wrong with the disk of a server that is connected.
	NoticeDiskFull = "disk-full"
	NoticeReadOnly = "read-only"
)

// LinkFailure is what the user is told about a connection that failed.
type LinkFailure struct {
	Category string `json:"category"`
	// Detail is the error as it came, without secrets.
	Detail string `json:"detail"`
	At     string `json:"at"`
	// Attempt counts the attempts since the last connection that worked. It is
	// 0 for a connection that was lost.
	Attempt int `json:"attempt"`
}

var (
	errNoSFTP     = errors.New("the server does not offer file access (SFTP)")
	errSilent     = errors.New("the server stopped answering")
	errDiskFull   = errors.New("the remote disk is full")
	errNoInodes   = errors.New("the remote disk has no room for more files (no free inodes)")
	errReadOnlyFS = errors.New("the remote file system is read-only")
)

// Winsock's own codes, as in tcpcheck.go.
const (
	wsaNetDown         = syscall.Errno(10050)
	wsaNetUnreachable  = syscall.Errno(10051)
	wsaAborted         = syscall.Errno(10053)
	wsaReset           = syscall.Errno(10054)
	wsaHostUnreachable = syscall.Errno(10065)
)

func isAny(err error, codes ...syscall.Errno) bool {
	return slices.ContainsFunc(codes, func(code syscall.Errno) bool { return errors.Is(err, code) })
}

// diagnose names the reason for err. said is what the server sent in plain
// words before it closed the connection.
func diagnose(err error, said string) string {
	var (
		fatal   *connectError
		dns     *net.DNSError
		network *net.OpError
		answer  *textproto.Error
		timeout net.Error
	)
	text := strings.ToLower(said + "\n" + err.Error())
	says := func(parts ...string) bool {
		return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(text, part) })
	}
	category := FailUnknown
	switch {
	case says("system is going down", "system is booting up", "shutting down"):
		category = FailShutdown
	case says("exceeded maxstartups", "not allowed at this time", "too many connections", "too many users", "maximum number of"):
		category = FailTooMany
	case errors.As(err, &fatal):
		category = FailAuth
		if fatal.state != StateAuth {
			category = FailHostKey
		}
	case errors.Is(err, errNoSFTP):
		category = FailSFTP
	case errors.As(err, &answer) && answer.Code == ftp.StatusNotLoggedIn, says("too many authentication failures"):
		category = FailAuth
	case errors.As(err, &dns):
		category = FailDNS
	case isAny(err, syscall.ECONNREFUSED, wsaRefused):
		category = FailRefused
	case isAny(err, syscall.ECONNRESET, syscall.EPIPE, syscall.ECONNABORTED, wsaReset, wsaAborted):
		category = FailReset
	case isAny(err, syscall.ENETUNREACH, syscall.ENETDOWN, wsaNetUnreachable, wsaNetDown):
		category = FailNetwork
	case isAny(err, syscall.EHOSTUNREACH, wsaHostUnreachable):
		category = FailUnreachable
	case errors.As(err, &network) && network.Op != "dial" && network.Timeout():
		// The port was open, but nothing spoke to us.
		category = FailUnreachable
	case errors.Is(err, wsaTimedOut), errors.Is(err, errTooSlow), errors.Is(err, errSilent), errors.Is(err, context.DeadlineExceeded),
		errors.As(err, &timeout) && timeout.Timeout():
		category = FailTimeout
	}
	switch category {
	case FailDNS, FailTimeout, FailUnreachable:
		if !hasNetwork() {
			return FailNetwork
		}
	}
	return category
}

// hasNetwork reports whether this computer has an address on any network.
var hasNetwork = func() bool {
	all, err := net.Interfaces()
	if err != nil {
		return true
	}
	for _, i := range all {
		if i.Flags&net.FlagLoopback != 0 || i.Flags&net.FlagUp == 0 || i.Flags&net.FlagRunning == 0 {
			continue
		}
		addrs, err := i.Addrs()
		if err != nil {
			return true
		}
		for _, a := range addrs {
			if ip, ok := a.(*net.IPNet); ok && ip.IP.IsGlobalUnicast() {
				return true
			}
		}
	}
	return false
}

// passes reports whether trying again soon may help. A refused sign-in is never
// repeated: that locks accounts.
func passes(category string) bool {
	switch category {
	case FailNetwork, FailTimeout, FailRefused, FailUnreachable, FailReset, FailShutdown, FailTooMany:
		return true
	}
	return false
}

// exact is the error in the words of whoever reported it.
func exact(err error, said, secret string) string {
	text := err.Error()
	var fatal *connectError
	if errors.As(err, &fatal) && fatal.cause != nil {
		text = fmt.Sprintf("%s (%s)", fatal.msg, fatal.cause)
	}
	if said = strings.TrimSpace(said); said != "" {
		text = fmt.Sprintf("The server said: %s (%s)", strings.ToValidUTF8(said, "\uFFFD"), text)
	}
	if secret != "" {
		text = strings.ReplaceAll(text, secret, "[hidden]")
	}
	return text
}

// openingConn keeps what a server says in plain text before SSH begins, which
// is how sshd explains that it takes no more connections.
type openingConn struct {
	net.Conn
	mu   sync.Mutex
	text []byte
}

const maxOpening = 512

func (c *openingConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.mu.Lock()
	if room := maxOpening - len(c.text); room > 0 && n > 0 {
		c.text = append(c.text, p[:min(room, n)]...)
	}
	c.mu.Unlock()
	return n, err
}

func (c *openingConn) said() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	before, _, _ := strings.Cut(string(c.text), "SSH-")
	return strings.TrimSpace(before)
}

// storageProblem asks for the state of the file system behind dir. nil means
// that nothing is known to be wrong with it.
func storageProblem(c *sftp.Client, dir string) error {
	if _, ok := c.HasExtension("statvfs@openssh.com"); !ok {
		return nil
	}
	at, err := c.StatVFS(dir)
	const readOnly = 1
	switch {
	case err != nil:
		return nil
	case at.Flag&readOnly != 0:
		return errReadOnlyFS
	case at.Blocks > 0 && at.Bavail*at.Frsize < blockSize:
		return errDiskFull
	case at.Files > 0 && at.Favail == 0:
		return errNoInodes
	}
	return nil
}

// explain finds the reason for a refusal the protocol has no word for.
func explain(c *sftp.Client, dir string, err error) error {
	var status *sftp.StatusError
	if errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxFailure {
		if known := storageProblem(c, dir); known != nil {
			return known
		}
	}
	return err
}

func storageNotice(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, errReadOnlyFS):
		return NoticeReadOnly
	}
	return NoticeDiskFull
}

// bootID changes with every start of a Linux server, and is "" elsewhere.
func bootID(c *sftp.Client) string {
	f, err := c.Open("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return ""
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 64))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}
