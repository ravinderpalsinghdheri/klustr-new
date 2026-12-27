package servers

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// Copies are compared by SHA-256: the original while it is read, the copy where
// it was written. On a server that takes a command there.

var (
	errNoSums = errors.New("no checksum could be read there")
	errDiffer = errors.New("the copy does not match the original (SHA-256), so it was deleted")
)

type sumClient = *ssh.Client

type summer struct {
	mu     sync.Mutex
	shells map[sumClient]*sumShell
}

func (s *summer) shell(client sumClient) *sumShell {
	s.mu.Lock()
	defer s.mu.Unlock()
	shell := s.shells[client]
	if shell == nil {
		shell = &sumShell{client: client, turn: make(chan struct{}, 1)}
		s.shells[client] = shell
		go func() {
			_ = client.Wait()
			s.mu.Lock()
			delete(s.shells, client)
			s.mu.Unlock()
		}()
	}
	return shell
}

// sumShell is one sh on a server that all transfers to it share: a server allows
// only some ten channels per connection.
type sumShell struct {
	client sumClient
	turn   chan struct{}

	// Only used by whoever has the turn.
	session *ssh.Session
	in      io.WriteCloser
	lines   chan string
	// none is set once it is known that this server gives no checksums.
	none bool
}

const (
	sumReady   = "nemesis-ready"
	sumTimeout = 15 * time.Second
	sumSetup   = `if command -v sha256sum >/dev/null 2>&1; then h() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then h() { shasum -a 256; }
else exit 3; fi
echo ` + sumReady + "\n"
)

func (s *sumShell) close() {
	if s.session != nil {
		_ = s.session.Close()
	}
	s.session, s.in, s.lines = nil, nil, nil
}

func (s *sumShell) open(ctx context.Context) error {
	session, err := newSession(ctx, s.client)
	if err != nil {
		return err
	}
	s.session = session
	if s.in, err = session.StdinPipe(); err != nil {
		return err
	}
	out, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	if err := session.Start("sh"); err != nil {
		return err
	}
	lines := make(chan string, 16)
	s.lines = lines
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(out)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
	}()
	if _, err := io.WriteString(s.in, sumSetup); err != nil {
		return err
	}
	// Some accounts greet every command.
	for range 50 {
		line, err := s.read(ctx)
		if err != nil {
			return err
		}
		if line == sumReady {
			return nil
		}
	}
	return errNoSums
}

func (s *sumShell) read(ctx context.Context) (string, error) {
	select {
	case line, ok := <-s.lines:
		if !ok {
			return "", io.EOF
		}
		return line, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// sum returns errNoSums when the server does not say.
func (s *sumShell) sum(ctx context.Context, file string) (string, error) {
	select {
	case s.turn <- struct{}{}:
		defer func() { <-s.turn }()
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if s.none {
		return "", errNoSums
	}
	for try := 1; ; try++ {
		if s.session == nil {
			start, cancel := context.WithTimeout(ctx, sumTimeout)
			err := s.open(start)
			cancel()
			if err != nil {
				s.close()
				if ctx.Err() != nil {
					return "", ctx.Err()
				}
				s.none = true
				return "", errNoSums
			}
		}
		_, err := fmt.Fprintf(s.in, "h < %s 2>/dev/null || echo fail\n", shellQuote(file))
		line := ""
		if err == nil {
			line, err = s.read(ctx)
		}
		if err != nil {
			// What it would still say belongs to no later question.
			s.close()
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			if try == 1 {
				continue
			}
			return "", errNoSums
		}
		sum, _, _ := strings.Cut(line, " ")
		if raw, err := hex.DecodeString(sum); err != nil || len(raw) != sha256.Size {
			return "", errNoSums
		}
		return sum, nil
	}
}

// check compares the finished copy it.part with what was read. checked is false
// where the target cannot tell.
func (t *transfer) check(ctx context.Context, to target, it *item) (checked bool, err error) {
	got := ""
	switch to := to.(type) {
	case localTarget:
		f, err := to.root.Open(filepath.FromSlash(it.part))
		if err != nil {
			return false, err
		}
		defer f.Close()
		sum := sha256.New()
		if _, err := io.Copy(sum, readerWith{ctx, f}); err != nil {
			return false, err
		}
		got = hex.EncodeToString(sum.Sum(nil))
	case remotePlace:
		if got, err = t.sums(ctx, to.at(it.part)); errors.Is(err, errNoSums) {
			return false, nil
		} else if err != nil {
			return false, err
		}
	default:
		return false, nil
	}
	if got != hex.EncodeToString(it.sum.Sum(nil)) {
		return false, errDiffer
	}
	return true, nil
}

type readerWith struct {
	ctx context.Context
	r   io.Reader
}

func (r readerWith) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

// startSum makes it.sum cover what is already written, reading that part of the
// original again when it was not followed.
func (it *item) startSum(ctx context.Context, src io.ReaderAt) error {
	if it.sum != nil && it.summed == it.offset {
		return nil
	}
	it.sum, it.summed = sha256.New(), 0
	n, err := io.Copy(it.sum, readerWith{ctx, io.NewSectionReader(src, 0, it.offset)})
	it.summed = n
	if err == nil && n != it.offset {
		err = errors.New("the original became shorter while it was copied")
	}
	return err
}
