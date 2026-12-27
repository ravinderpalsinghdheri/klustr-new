package databases

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"klustr/internal/servers"
)

// Outside is what the package needs from the rest of the application. Each may
// be nil, which makes the feature unavailable.
type Outside struct {
	// Login returns a saved SSH server and the secret typed for it in this run.
	Login func(serverID string) (servers.Server, string, error)
	// DialService connects to a Kubernetes Service.
	DialService func(ctx context.Context, kubeContext, namespace, service string, port int) (net.Conn, error)
	// Workload describes the Pods behind a Service.
	Workload func(ctx context.Context, kubeContext, namespace, service string) (Workload, error)
	// PodLogs returns the last lines of the Pods behind a Service.
	PodLogs func(ctx context.Context, kubeContext, namespace, service string, lines int) (string, error)
}

// Workload is what Kubernetes knows about a database. A percentage is -1 when
// there is no limit to measure against, or no metrics API.
type Workload struct {
	Pods       int
	Ready      int
	CPUPercent float64
	MemPercent float64
	Problem    string
	// Operator is set for a CloudNativePG cluster.
	Operator *OperatorCluster
}

type OperatorCluster struct {
	Name             string
	Phase            string
	Instances, Ready int
	Primary          string
	Members          []string
	LastBackup       string
	LastFailedBackup string
	FirstRecovery    string
}

// routeError is a failure on the way to the database, which says nothing about
// the database itself.
type routeError struct{ err error }

func (e routeError) Error() string { return e.err.Error() }
func (e routeError) Unwrap() error { return e.err }

// links holds one SSH connection per server, shared by the databases that go
// through it. The Servers workspace knows nothing of them.
type links struct {
	login func(string) (servers.Server, string, error)
	mu    sync.Mutex
	open  map[string]*sharedLink
}

type sharedLink struct {
	mu   sync.Mutex
	link *servers.Link
	gone <-chan struct{}
	// A refused sign-in is not repeated every few seconds: that locks accounts.
	refused      error
	refusedUntil time.Time
	secret       string
}

const refusedPause = 5 * time.Minute

func (l *links) get(ctx context.Context, serverID string) (*servers.Link, error) {
	if l.login == nil {
		return nil, routeError{errors.New("SSH is not available")}
	}
	l.mu.Lock()
	s := l.open[serverID]
	if s == nil {
		s = &sharedLink{}
		l.open[serverID] = s
	}
	l.mu.Unlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.link != nil {
		select {
		case <-s.gone:
			s.link = nil
		default:
			return s.link, nil
		}
	}
	server, secret, err := l.login(serverID)
	if err != nil {
		return nil, routeError{err}
	}
	if s.refused != nil && secret == s.secret && time.Now().Before(s.refusedUntil) {
		return nil, s.refused
	}
	link, err := servers.Dial(ctx, server, secret)
	if err != nil {
		var refused *servers.SignInError
		if errors.As(err, &refused) {
			err = fmt.Errorf("SSH to %s: %s. Sign in to it in Servers first", server.Name, refused.Message)
			s.refused, s.refusedUntil, s.secret = routeError{err}, time.Now().Add(refusedPause), secret
			return nil, s.refused
		}
		return nil, routeError{fmt.Errorf("SSH to %s: %w", server.Name, err)}
	}
	s.link, s.gone, s.refused = link, link.Gone(), nil
	return link, nil
}

// drop closes a connection that stopped answering.
func (l *links) drop(serverID string, link *servers.Link) {
	l.mu.Lock()
	s := l.open[serverID]
	l.mu.Unlock()
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.link == link {
		s.link = nil
	}
	_ = link.Close()
}

// retain closes the connections no database needs any more.
func (l *links) retain(needed map[string]bool) {
	l.mu.Lock()
	var closing []*sharedLink
	for id, s := range l.open {
		if !needed[id] {
			closing = append(closing, s)
			delete(l.open, id)
		}
	}
	l.mu.Unlock()
	for _, s := range closing {
		go func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.link != nil {
				_ = s.link.Close()
				s.link = nil
			}
		}()
	}
}

type dialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// dialer returns how to reach in. The address the drivers pass is ignored for
// Kubernetes, where the Service is the address.
func (m *Manager) dialer(in Instance) dialFunc {
	switch in.Route {
	case RouteSSH:
		return func(ctx context.Context, _, addr string) (net.Conn, error) {
			link, err := m.links.get(ctx, in.ServerID)
			if err != nil {
				return nil, err
			}
			conn, err := link.DialTCP(ctx, addr)
			if err != nil && ctx.Err() != nil {
				// The server or the tunnel hangs. Which one is not known.
				m.links.drop(in.ServerID, link)
				return nil, routeError{errors.New("the SSH server did not open the connection in time")}
			}
			if err != nil {
				return nil, err
			}
			return withDeadlines(conn), nil
		}
	case RouteKubernetes:
		return func(ctx context.Context, _, _ string) (net.Conn, error) {
			if m.outside.DialService == nil {
				return nil, routeError{errors.New("kubernetes is not available")}
			}
			conn, err := m.outside.DialService(ctx, in.KubeContext, in.KubeNamespace, in.KubeService, in.Port)
			if err != nil {
				return nil, routeError{err}
			}
			return conn, nil
		}
	default:
		d := &net.Dialer{Timeout: in.patience(), KeepAlive: 30 * time.Second}
		return d.DialContext
	}
}

func (in Instance) address() string {
	if in.Port == 0 {
		return in.Host
	}
	return net.JoinHostPort(in.Host, strconv.Itoa(in.Port))
}

// patience is how long to wait for a connection.
func (in Instance) patience() time.Duration {
	if in.TimeoutSeconds > 0 {
		return time.Duration(in.TimeoutSeconds) * time.Second
	}
	return dialTimeout
}

// atLeast leaves time for the reading itself after a slow connection.
func (in Instance) atLeast(d time.Duration) time.Duration {
	return max(d, in.patience()+12*time.Second)
}

// command runs a read-only shell script on the machine of in.
func (m *Manager) command(ctx context.Context, in Instance, script string) (string, error) {
	switch in.HostSource {
	case HostServer:
		link, err := m.links.get(ctx, in.ServerID)
		if err != nil {
			return "", err
		}
		out, errOut, exit, err := link.Run(ctx, "sh -c "+shellQuote(script))
		if err != nil {
			if ctx.Err() != nil {
				m.links.drop(in.ServerID, link)
				return "", errors.New("the server did not answer in time")
			}
			return "", err
		}
		return out, exitProblem(exit, errOut)
	case HostLocal:
		if runtime.GOOS == "windows" {
			return "", errors.New("not supported on Windows")
		}
		cmd := exec.CommandContext(ctx, "sh", "-c", script)
		var out, errOut strings.Builder
		cmd.Stdout, cmd.Stderr = &out, &errOut
		err := cmd.Run()
		var exit *exec.ExitError
		if errors.As(err, &exit) && ctx.Err() == nil {
			return out.String(), exitProblem(exit.ExitCode(), errOut.String())
		}
		return out.String(), err
	default:
		return "", errors.New("needs a server or this computer as the source of its figures")
	}
}

func exitProblem(exit int, stderr string) error {
	if exit == 0 {
		return nil
	}
	if stderr = strings.TrimSpace(stderr); stderr != "" {
		line, _, _ := strings.Cut(stderr, "\n")
		return errors.New(clip(line))
	}
	return fmt.Errorf("the command ended with status %d", exit)
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
