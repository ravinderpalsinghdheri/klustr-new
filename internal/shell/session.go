package shell

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"klustr/internal/audit"
	"klustr/internal/servers"

	"golang.org/x/crypto/ssh"
)

// session is one tab: a server and at most one connection to it. One run at a
// time owns that connection; a new one starts only when the last has ended.
type session struct {
	m      *Manager
	owner  uint
	server servers.Server

	mu     sync.Mutex
	info   Info
	secret string
	cols   uint16
	rows   uint16
	// keyRemoved is set once the key of server is off the list.
	keyRemoved bool
	refused    *servers.SignInError
	live       *liveShell
	closed     bool
	// run counts the runs; what an earlier one still reports is ignored.
	run int
	// endReason says why the user ended the run, for the history.
	endReason string
	cancel    context.CancelFunc
	done      chan struct{}
}

type liveShell struct {
	session *ssh.Session
	input   chan string
	// stalled ends a connection that takes no more input.
	stalled chan struct{}
	once    sync.Once
}

var errEnded = errors.New("the shell ended")

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func (s *session) snapshot() Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.info
}

// update changes what the window shows. Sent under the lock, so the window gets
// the states in order.
func (s *session) update(run int, change func(*Info)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || run != s.run {
		return
	}
	change(&s.info)
	s.m.events.State(s.owner, s.info)
}

func (s *session) connect(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("this session is closed")
	}
	if s.cancel != nil {
		s.endReason = "Connected again by the user"
		s.cancel()
	}
	before, done := s.done, make(chan struct{})
	ctx, cancel := context.WithCancel(ctx)
	s.run++
	s.cancel, s.done = cancel, done
	s.refused = nil
	s.info.Problem, s.info.Needs, s.info.HostKey = "", "", servers.HostKey{}
	s.info.Attempt, s.info.NextAttemptAt = 0, ""
	s.info.State = Connecting
	if s.info.WasConnected {
		s.info.State = Reconnecting
	}
	s.m.events.State(s.owner, s.info)
	go func(run int) {
		defer close(done)
		defer cancel()
		if before != nil {
			<-before
		}
		s.keepConnected(ctx, run)
	}(s.run)
	return nil
}

func (s *session) stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.endReason = "Disconnected by the user"
	if s.cancel != nil {
		s.cancel()
	}
}

func (s *session) close() { s.closeFor("The shell tab was closed") }

func (s *session) closeFor(reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.endReason = reason
	s.closed, s.secret, s.refused = true, "", nil
	if s.cancel != nil {
		s.cancel()
	}
}

func (s *session) setAutoReconnect(on bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.info.AutoReconnect = on
	s.m.events.State(s.owner, s.info)
	if !on && s.info.State == Reconnecting && s.info.Attempt > 0 && s.cancel != nil {
		s.cancel()
	}
}

// keepConnected connects, runs the shell and, when that was asked for, connects
// again after a loss. Only a lost connection is retried: a first or manual
// attempt that fails has the user in front of it, and a refused sign-in
// repeated on its own would lock accounts.
func (s *session) keepConnected(ctx context.Context, run int) {
	attempt := 0
	lost := false
	// record is the history of this run: one session from the first sign-in,
	// through its reconnects, to the end.
	var record *audit.Session
	for {
		began := time.Now()
		link, err := s.dial(ctx)
		if err == nil {
			if record == nil {
				record = s.m.begin(s.server, began)
				record.Connected(link.LocalIP())
			} else {
				record.Reconnected(link.LocalIP())
			}
			started := time.Now()
			err = s.serve(ctx, run, link, record)
			if errors.Is(err, errEnded) {
				record.End("The shell exited")
				s.update(run, func(i *Info) { i.State, i.Problem = Disconnected, "" })
				return
			}
			if ctx.Err() == nil {
				lost = true
				if time.Since(started) >= stableAfter {
					attempt = 0
				}
				record.Event(audit.EventLost, "The connection was lost: "+err.Error())
				s.update(run, func(i *Info) { i.State, i.Problem = Lost, err.Error() })
			}
		}
		if ctx.Err() != nil {
			reason := s.reason()
			if record == nil {
				s.m.begin(s.server, began).Fail(audit.EventConnectFailed, "Stopped before signing in: "+reason)
			}
			record.End(reason)
			s.update(run, func(i *Info) { i.State, i.Problem, i.Attempt, i.NextAttemptAt = Disconnected, "", 0, "" })
			return
		}
		var refused *servers.SignInError
		if errors.As(err, &refused) {
			if record == nil {
				s.m.begin(s.server, began).Fail(servers.FailureEvent(err), refused.Message)
			} else {
				record.Event(servers.FailureEvent(err), "Reconnect refused: "+refused.Message)
				record.End("The reconnect was refused: " + refused.Message)
			}
			s.refuse(run, refused)
			return
		}
		if !lost || attempt >= len(s.m.delays) {
			if record == nil {
				s.m.begin(s.server, began).Fail(servers.FailureEvent(err), err.Error())
			} else {
				record.End("Could not reconnect: " + err.Error())
			}
			s.update(run, func(i *Info) { i.State, i.Problem, i.NextAttemptAt = Failed, err.Error(), "" })
			return
		}
		if !s.snapshot().AutoReconnect {
			record.End("The connection was lost and automatic reconnect is off")
			return
		}
		delay := s.m.delays[attempt]
		attempt++
		record.Event(audit.EventReconnecting, fmt.Sprintf("Reconnect attempt %d of %d in %s: %s", attempt, len(s.m.delays), delay, err.Error()))
		s.update(run, func(i *Info) {
			i.State, i.Problem, i.Attempt = Reconnecting, err.Error(), attempt
			i.NextAttemptAt = time.Now().Add(delay).UTC().Format(time.RFC3339)
		})
		select {
		case <-ctx.Done():
		case <-time.After(delay):
			s.update(run, func(i *Info) { i.NextAttemptAt = "" })
		}
	}
}

func (s *session) refuse(run int, refused *servers.SignInError) {
	s.mu.Lock()
	if run == s.run {
		s.refused = refused
	}
	s.mu.Unlock()
	s.update(run, func(i *Info) {
		i.State, i.Problem, i.Needs, i.NextAttemptAt = Failed, refused.Message, refused.Needs, ""
		// Only a first key is the user's to confirm. A changed one is refused.
		if refused.State == servers.StateHostKey {
			i.HostKey = refused.HostKey
		}
	})
}

// signIn is what to sign in with now. After the key was removed that is what the
// saved server uses since, if anything.
func (s *session) signIn() (servers.Server, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	server := s.server
	if !s.keyRemoved {
		return server, s.secret, nil
	}
	refused := &servers.SignInError{State: servers.StateAuth, Message: servers.ErrNoKey.Error()}
	if server.ID == "" || s.m.login == nil {
		refused.Message = "the SSH key of this session was removed; open a new session"
		return server, "", refused
	}
	saved, secret, err := s.m.login(server.ID)
	if err != nil || saved.NeedsSignIn() {
		return server, "", refused
	}
	server.Auth, server.KeyPath, server.CertPath = saved.Auth, saved.KeyPath, saved.CertPath
	s.info.Auth = saved.Auth
	if s.secret != "" {
		secret = s.secret
	}
	return server, secret, nil
}

// dial returns as soon as ctx ends. A sign-in cannot be interrupted, so one that
// still succeeds after that is closed again.
func (s *session) dial(ctx context.Context) (*servers.Link, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	server, secret, err := s.signIn()
	if err != nil {
		return nil, err
	}
	type result struct {
		link *servers.Link
		err  error
	}
	ch := make(chan result, 1)
	go func() {
		link, err := s.m.dial(ctx, server, secret)
		ch <- result{link, err}
	}()
	select {
	case r := <-ch:
		return r.link, r.err
	case <-ctx.Done():
		go func() {
			if r := <-ch; r.link != nil {
				_ = r.link.Close()
			}
		}()
		return nil, ctx.Err()
	}
}

// serve runs a shell on link until it ends, and closes link. It returns
// errEnded when the shell exited by itself, and otherwise why it is gone.
func (s *session) serve(ctx context.Context, run int, link *servers.Link, record *audit.Session) error {
	out := s.m.events.Output(s.owner, s.info.ID)
	defer func() { _ = out.Close() }()
	defer func() { _ = link.Close() }()

	s.mu.Lock()
	cols, rows := s.cols, s.rows
	s.mu.Unlock()
	openCtx, cancelOpen := context.WithTimeout(ctx, openTimeout)
	defer cancelOpen()
	session, stdin, err := link.Shell(openCtx, cols, rows, out)
	if err != nil {
		record.Event(audit.EventConnectFailed, "The shell could not start: "+err.Error())
		return err
	}
	record.Event(audit.EventTerminalOpened, fmt.Sprintf("Interactive shell opened (%dx%d)", cols, rows))
	defer record.Event(audit.EventTerminalClosed, "Shell closed")
	ended := make(chan error, 1)
	go func() { ended <- session.Wait() }()

	// Input is queued so a stalled connection cannot block the caller, and
	// keeps its order.
	live := &liveShell{session: session, input: make(chan string, 256), stalled: make(chan struct{})}
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		for {
			select {
			case data := <-live.input:
				if _, err := io.WriteString(stdin, data); err != nil {
					return
				}
			case <-finished:
				return
			}
		}
	}()
	s.setLive(run, live)
	defer s.setLive(run, nil)
	s.update(run, func(i *Info) {
		i.State, i.WasConnected, i.Problem, i.Needs, i.HostKey = Connected, true, "", "", servers.HostKey{}
		i.Attempt, i.NextAttemptAt, i.LastCheckAt, i.LatencyMillis = 0, "", now(), -1
	})

	check := newCheck(link)
	check.start(s.m.timeout)
	tick := time.NewTicker(s.m.interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			// Set first: on a stalled connection even the request to close blocks.
			force := time.AfterFunc(closeTimeout, func() { _ = link.Close() })
			_ = session.Close()
			<-ended
			force.Stop()
			return ctx.Err()
		case err := <-ended:
			var exit *ssh.ExitError
			if err == nil || errors.As(err, &exit) {
				return errEnded
			}
			return errors.New("the connection was closed")
		case <-live.stalled:
			return errors.New("the server takes no more input")
		case <-tick.C:
			s.update(run, func(i *Info) { i.State = Checking })
			check.start(s.m.timeout)
		case err := <-check.answer:
			took := check.finish()
			if err != nil {
				return errors.New("the connection was closed")
			}
			s.update(run, func(i *Info) { i.State, i.LastCheckAt, i.LatencyMillis = Connected, now(), took.Milliseconds() })
		case <-check.late:
			if !check.busy() {
				return errors.New("the server does not answer")
			}
			// The answer waits behind a lot of output, which itself is proof.
			s.update(run, func(i *Info) { i.State, i.LastCheckAt = Connected, now() })
		}
	}
}

// check asks a server for a sign of life on the connection it already has.
type check struct {
	link    *servers.Link
	answer  chan error
	late    <-chan time.Time
	sent    time.Time
	before  int64
	pending bool
}

func newCheck(link *servers.Link) *check { return &check{link: link, answer: make(chan error, 1)} }

// start sends a request. While the last one is still on its way it only waits
// for that again, and not at all while that wait is still running.
func (c *check) start(timeout time.Duration) {
	if c.late != nil {
		return
	}
	c.before = c.link.Received()
	c.late = time.After(timeout)
	if c.pending {
		return
	}
	c.pending, c.sent = true, time.Now()
	go func() { c.answer <- c.link.Ping() }()
}

func (c *check) finish() time.Duration {
	c.pending, c.late = false, nil
	return time.Since(c.sent)
}

func (c *check) busy() bool {
	c.late = nil
	return c.link.Received() != c.before
}

func (s *session) setLive(run int, live *liveShell) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if live == nil || run == s.run {
		s.live = live
	}
}

func (s *session) send(data string) {
	s.mu.Lock()
	live := s.live
	s.mu.Unlock()
	if live == nil {
		return
	}
	select {
	case live.input <- data:
	default:
		live.once.Do(func() { close(live.stalled) })
	}
}

func (s *session) resize(cols, rows uint16) {
	s.mu.Lock()
	s.cols, s.rows = cols, rows
	live := s.live
	s.mu.Unlock()
	if live != nil {
		// Off the caller's goroutine: the write blocks on a stalled connection.
		go func() { _ = live.session.WindowChange(int(rows), int(cols)) }()
	}
}

// reason is why the user ended the run.
func (s *session) reason() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.endReason == "" {
		return "Disconnected by the user"
	}
	return s.endReason
}
