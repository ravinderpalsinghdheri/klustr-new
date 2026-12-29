package servers

import (
	"context"
	"errors"
	"net"
	"strings"
	"time"

	"klustr/internal/audit"

	"golang.org/x/crypto/ssh"
)

// SetRecorder makes the manager record its SSH connections in r. Without one
// nothing is recorded.
func (m *Manager) SetRecorder(r *audit.Recorder) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.audit = r
}

func (m *Manager) recorder() *audit.Recorder {
	if m.base != nil {
		return m.base.recorder()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.audit
}

// Environment is the one chosen for a group of the server, or else what the
// names of its groups, its role and its tags tell.
func (m *Manager) Environment(s Server) string {
	labels := append([]string{s.Role}, s.Tags...)
	var chosen []string
	for _, g := range m.Groups() {
		for _, id := range g.ServerIDs {
			if id == s.ID && s.ID != "" {
				labels = append(labels, g.Name)
				chosen = append(chosen, g.Environment)
			}
		}
	}
	if env := audit.Environment(chosen...); env != audit.EnvUnclassified {
		return env
	}
	return audit.Environment(labels...)
}

// AuditStart describes a connection to s for the history.
func (m *Manager) AuditStart(s Server, typ, by string, at time.Time) audit.Start {
	return audit.Start{
		ServerID: s.ID, ServerName: s.Name, Environment: m.Environment(s), Host: s.Host, Port: s.Port,
		RemoteUser: s.User, Type: typ, InitiatedBy: by, At: at,
	}
}

// recordFailure notes a connection that never signed in.
func (m *Manager) recordFailure(s Server, typ, by string, at time.Time, err error) {
	m.recorder().Begin(m.AuditStart(s, typ, by, at)).Fail(FailureEvent(err), err.Error())
}

// FailureEvent tells a refused sign-in from a connection that was not made.
func FailureEvent(err error) string {
	var fatal *connectError
	if errors.As(err, &fatal) && fatal.state == StateAuth {
		return audit.EventAuthFailed
	}
	var refused *SignInError
	if errors.As(err, &refused) && refused.State == StateAuth {
		return audit.EventAuthFailed
	}
	if timedOut(err) {
		return audit.EventTimedOut
	}
	return audit.EventConnectFailed
}

// timedOut tells a connection that got no answer in time from one refused.
func timedOut(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	// Some SSH handshake errors carry the timeout only in their text.
	return err != nil && strings.Contains(err.Error(), "i/o timeout")
}

// localIP is the address of this computer that a connection leaves from.
func localIP(client *ssh.Client) string {
	if client == nil || client.LocalAddr() == nil {
		return ""
	}
	host, _, err := net.SplitHostPort(client.LocalAddr().String())
	if err != nil {
		return ""
	}
	return host
}

// LocalIP is the address of this computer the link leaves from.
func (l *Link) LocalIP() string { return localIP(l.client) }

// endAudit ends the record of the shared connection, if one is open. The
// caller must not hold c.mu.
func (c *conn) endAudit(reason string) {
	c.mu.Lock()
	sess := c.audit
	c.audit = nil
	c.mu.Unlock()
	sess.End(reason)
}
