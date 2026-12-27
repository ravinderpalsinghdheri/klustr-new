package servers

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/textproto"
	"path"
	"strconv"
	"sync"
	"time"

	"github.com/jlaffaye/ftp"
)

const (
	// Servers allow few connections per user, and each does one thing at a
	// time: these are for transfers, beside the one for browsing.
	ftpConnections = 3
	ftpIdle        = 60 * time.Second
	ftpDrain       = 10 * time.Second
	ftpUnchecked   = 5 * time.Second
	ftpListingAge  = 5 * time.Second
	// maxLinksFollowed bounds how many links of one folder are looked behind,
	// one question at a time.
	maxLinksFollowed = 50
)

// idleConn gives up on a peer that stays silent, which FTP itself never does.
type idleConn struct{ net.Conn }

func (c idleConn) Read(p []byte) (int, error) {
	_ = c.SetReadDeadline(time.Now().Add(ftpIdle))
	return c.Conn.Read(p)
}

func (c idleConn) Write(p []byte) (int, error) {
	_ = c.SetWriteDeadline(time.Now().Add(ftpIdle))
	return c.Conn.Write(p)
}

// secureData is an encrypted data connection. The server sends session tickets
// on it that nobody reads during an upload, and closing a socket with unread
// data resets it, which can cost the end of the file. So they are read first.
type secureData struct {
	*tls.Conn
	raw net.Conn
}

func (c secureData) Close() error {
	give := time.AfterFunc(ftpDrain, func() { _ = c.raw.Close() })
	defer give.Stop()
	if c.CloseWrite() == nil {
		if tcp, ok := c.raw.(*net.TCPConn); ok {
			_ = tcp.CloseWrite()
		}
		_, _ = io.Copy(io.Discard, c.Conn)
	}
	return c.raw.Close()
}

// ftpConn is one signed-in control connection and its data connections.
type ftpConn struct {
	*ftp.ServerConn
	used time.Time

	mu     sync.Mutex
	raw    []net.Conn
	killed bool
}

// kill ends whatever the connection is doing.
func (c *ftpConn) kill() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.killed = true
	for _, raw := range c.raw {
		_ = raw.Close()
	}
}

func (c *ftpConn) dead() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.killed
}

func (c *ftpConn) track(raw net.Conn) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.killed {
		_ = raw.Close()
		return net.ErrClosed
	}
	// Only the control connection and the latest data connection matter.
	if len(c.raw) > 1 {
		c.raw = c.raw[:1]
	}
	c.raw = append(c.raw, raw)
	return nil
}

// ftpLink is a signed-in FTP server.
type ftpLink struct {
	host, addr, user, password string
	protocol                   string
	certificate                string
	// hidden lists names that begin with a dot, for servers that know how.
	hidden bool
	start  string

	mainMu sync.Mutex
	main   *ftpConn

	mu    sync.Mutex
	limit int
	idle  []*ftpConn
	slots chan struct{}
	gone  chan struct{}
	once  sync.Once
	// lost is why it ended, unless the user ended it.
	lost error
}

type certificateError struct{ Certificate }

func (certificateError) Error() string {
	return "The certificate of this server is not vouched for by an authority this computer trusts, or names another host"
}

func fingerprintOf(cert *x509.Certificate) string {
	sum := sha256.Sum256(cert.Raw)
	return "SHA256:" + hex.EncodeToString(sum[:])
}

// tlsConfig is made anew for each control connection: servers want a data
// connection to resume the session of its own control connection.
func (l *ftpLink) tlsConfig(refused *error) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS12,
		ServerName:         l.host,
		ClientSessionCache: tls.NewLRUClientSessionCache(4),
		// Checked below, where a certificate the user accepted passes too.
		InsecureSkipVerify: true, //nolint:gosec
		VerifyConnection: func(state tls.ConnectionState) error {
			if len(state.PeerCertificates) == 0 {
				return errors.New("the server showed no certificate")
			}
			cert := state.PeerCertificates[0]
			fingerprint := fingerprintOf(cert)
			if l.certificate != "" && l.certificate == fingerprint {
				return nil
			}
			between := x509.NewCertPool()
			for _, c := range state.PeerCertificates[1:] {
				between.AddCert(c)
			}
			if _, err := cert.Verify(x509.VerifyOptions{DNSName: l.host, Intermediates: between}); err != nil {
				*refused = certificateError{Certificate{Fingerprint: fingerprint, Subject: cert.Subject.String(), Expires: stamp(cert.NotAfter)}}
				return *refused
			}
			return nil
		},
	}
}

func (l *ftpLink) dial(ctx context.Context) (*ftpConn, error) {
	c := &ftpConn{used: time.Now()}
	var refused error
	var secure *tls.Config
	options := []ftp.DialOption{
		// Machine-readable listings hide which folders are links.
		ftp.DialWithDisabledMLSD(true),
		ftp.DialWithForceListHidden(l.hidden),
		ftp.DialWithWritingMDTM(true),
	}
	if l.protocol != ProtocolFTP {
		secure = l.tlsConfig(&refused)
		if l.protocol == ProtocolFTPSImplicit {
			options = append(options, ftp.DialWithTLS(secure))
		} else {
			options = append(options, ftp.DialWithExplicitTLS(secure))
		}
	}
	control := true
	dialer := net.Dialer{Timeout: dialTimeout}
	options = append(options, ftp.DialWithDialFunc(func(network, addr string) (net.Conn, error) {
		first := control
		control = false
		var raw net.Conn
		var err error
		if first {
			raw, err = dialer.DialContext(ctx, network, addr)
		} else {
			raw, err = dialer.Dial(network, addr)
		}
		if err != nil {
			return nil, err
		}
		if err := c.track(raw); err != nil {
			return nil, err
		}
		conn := net.Conn(idleConn{raw})
		switch {
		case secure == nil:
			return conn, nil
		case !first:
			return secureData{tls.Client(conn, secure), raw}, nil
		case l.protocol == ProtocolFTPSImplicit:
			return tls.Client(conn, secure), nil
		}
		return conn, nil
	}))
	stop := context.AfterFunc(ctx, c.kill)
	defer stop()
	conn, err := ftp.Dial(l.addr, options...)
	if err == nil {
		c.ServerConn = conn
		if err = conn.Login(l.user, l.password); err != nil {
			c.kill()
		}
	}
	switch {
	case refused != nil:
		return nil, refused
	case err != nil && ctx.Err() != nil:
		return nil, errTooSlow
	case err != nil:
		return nil, err
	}
	return c, nil
}

func openFTPLink(ctx context.Context, l *fileLink, info *FileLink, certificate string) error {
	if l.secret == "" && info.User != "anonymous" {
		info.State, info.Needs, info.Problem = StateAuth, NeedsPassword, "Enter the FTP password for "+info.User
		return nil
	}
	link := &ftpLink{
		host: info.Host, addr: net.JoinHostPort(info.Host, strconv.Itoa(info.Port)), user: info.User, password: l.secret,
		protocol: info.Protocol, certificate: certificate, hidden: true,
		limit: ftpConnections, slots: make(chan struct{}, ftpConnections), gone: make(chan struct{}),
	}
	c, err := link.dial(ctx)
	if err != nil {
		info.State, info.Problem = LinkFailed, ftpProblem(err)
		var cert certificateError
		var said *textproto.Error
		switch {
		case errors.As(err, &cert):
			info.State, info.Certificate = LinkCertificate, cert.Certificate
		case errors.As(err, &said) && said.Code == ftp.StatusNotLoggedIn:
			info.State, info.Needs = StateAuth, NeedsPassword
		}
		return err
	}
	link.main = c
	if link.start, err = c.CurrentDir(); err != nil || !path.IsAbs(link.start) {
		link.start = "/"
	}
	link.settleHidden(ctx)
	l.ftp = link
	info.State, info.Address = LinkConnected, addressOf(link.main.raw[0].RemoteAddr())
	return nil
}

// settleHidden finds out whether the server takes "LIST -a". One that does not
// answers with an error or, taking it for a name, with nothing.
func (l *ftpLink) settleHidden(ctx context.Context) {
	with, err := listFTP(l.main, l.start)
	if err == nil && len(with) > 0 {
		return
	}
	l.hidden = false
	c, dialErr := l.dial(ctx)
	if dialErr != nil {
		l.hidden = true
		return
	}
	without, plainErr := listFTP(c, l.start)
	if plainErr == nil && (err != nil || len(without) > 0) {
		l.main.kill()
		l.main = c
		return
	}
	l.hidden = true
	c.kill()
}

func ftpProblem(err error) string {
	var said *textproto.Error
	if errors.As(err, &said) {
		return "The server answered: " + said.Error()
	}
	return err.Error()
}

// fail ends the link because of err.
func (l *ftpLink) fail(err error) {
	l.mu.Lock()
	if l.lost == nil {
		l.lost = err
	}
	l.mu.Unlock()
	l.close()
}

func (l *ftpLink) reason() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.lost
}

// close ends every connection of the link.
func (l *ftpLink) close() {
	l.once.Do(func() { close(l.gone) })
	l.main.kill()
	l.mu.Lock()
	idle := l.idle
	l.idle = nil
	l.mu.Unlock()
	for _, c := range idle {
		c.kill()
	}
}

func (l *ftpLink) ended() bool {
	select {
	case <-l.gone:
		return true
	default:
		return false
	}
}

// waitGone returns once the browsing connection no longer works.
func (l *ftpLink) waitGone(every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-l.gone:
			return
		case <-tick.C:
		}
		if !l.mainMu.TryLock() {
			continue
		}
		err := l.main.NoOp()
		l.mainMu.Unlock()
		if err != nil {
			l.fail(err)
			return
		}
	}
}

// browse runs fn on the browsing connection.
func (l *ftpLink) browse(fn func(*ftpConn) error) error {
	l.mainMu.Lock()
	defer l.mainMu.Unlock()
	if l.ended() {
		return errConnectionLost
	}
	err := fn(l.main)
	if isLost(err) {
		l.fail(err)
	}
	return err
}

// acquire hands out a connection for a transfer. A server that takes fewer
// than we ask for is left at what it takes.
func (l *ftpLink) acquire(ctx context.Context) (*ftpConn, error) {
	for {
		select {
		case l.slots <- struct{}{}:
		case <-ctx.Done():
			return nil, net.ErrClosed
		case <-l.gone:
			return nil, errConnectionLost
		}
		for {
			l.mu.Lock()
			if len(l.idle) == 0 {
				l.mu.Unlock()
				break
			}
			c := l.idle[len(l.idle)-1]
			l.idle = l.idle[:len(l.idle)-1]
			l.mu.Unlock()
			if time.Since(c.used) < ftpUnchecked || c.NoOp() == nil {
				return c, nil
			}
			c.kill()
		}
		c, err := l.dial(ctx)
		if err == nil {
			if l.ended() {
				c.kill()
				<-l.slots
				return nil, errConnectionLost
			}
			return c, nil
		}
		l.mu.Lock()
		if l.limit > 1 && ctx.Err() == nil {
			// The slot stays taken, so one fewer is asked for from now on.
			l.limit--
			l.mu.Unlock()
			continue
		}
		l.mu.Unlock()
		<-l.slots
		return nil, err
	}
}

func (l *ftpLink) release(c *ftpConn, err error) {
	c.used = time.Now()
	l.mu.Lock()
	if isLost(err) || c.dead() || l.ended() {
		c.kill()
	} else {
		l.idle = append(l.idle, c)
	}
	l.mu.Unlock()
	<-l.slots
}

// listFTP goes into the folder first: not every server takes a path with
// spaces after "LIST -a".
func listFTP(c *ftpConn, dir string) ([]foundFile, error) {
	if err := c.ChangeDir(dir); err != nil {
		return nil, err
	}
	entries, err := c.List("")
	if err != nil {
		return nil, err
	}
	out := make([]foundFile, 0, len(entries))
	for _, e := range entries {
		if checkName(e.Name) != nil {
			continue
		}
		f := foundFile{name: e.Name, size: int64(e.Size), at: e.Time, mode: 0o644, link: e.Target}
		switch e.Type {
		case ftp.EntryTypeFolder:
			f.mode, f.size = fs.ModeDir|0o755, 0
		case ftp.EntryTypeLink:
			f.mode = fs.ModeSymlink | 0o777
		}
		out = append(out, f)
	}
	return out, nil
}

// statFTP follows links. It asks about a file and then about a folder.
func statFTP(c *ftpConn, full string) (fs.FileInfo, error) {
	size, err := c.FileSize(full)
	if err == nil {
		f := foundFile{name: path.Base(full), size: size, mode: 0o644}
		if at, err := c.GetTime(full); err == nil {
			f.at = at
		} else if isLost(err) {
			return nil, err
		}
		return f, nil
	}
	if isLost(err) {
		return nil, err
	}
	if err := c.ChangeDir(full); err == nil {
		return foundFile{name: path.Base(full), mode: fs.ModeDir | 0o755}, nil
	} else if isLost(err) {
		return nil, err
	}
	return nil, fs.ErrNotExist
}

func (l *ftpLink) isFull(p string) bool { return path.IsAbs(p) }
func (l *ftpLink) home() string         { return l.start }

func (l *ftpLink) resolve(dir string) (string, error) {
	if !path.IsAbs(dir) {
		return "", errors.New("this is not a full path")
	}
	return path.Clean(dir), nil
}

func (l *ftpLink) list(dir string) (FileListing, error) {
	if dir == "" {
		dir = l.start
	}
	listing := FileListing{Path: path.Clean(dir), Entries: []FileEntry{}}
	if !path.IsAbs(dir) {
		return listing, errors.New("this is not a full path")
	}
	err := l.browse(func(c *ftpConn) error {
		found, err := listFTP(c, listing.Path)
		if err != nil {
			return err
		}
		links := 0
		for _, f := range found {
			e := entryOf(f)
			// FTP does not say what the permissions are.
			e.Mode, e.Perm, e.Target = "", 0, f.link
			if f.at.IsZero() {
				e.Modified = ""
			}
			if e.Type == FileTypeLink && links < maxLinksFollowed {
				links++
				err := c.ChangeDir(path.Join(listing.Path, f.name))
				if isLost(err) {
					return err
				}
				e.ToDir = err == nil
			}
			listing.Entries = append(listing.Entries, e)
		}
		return nil
	})
	return listing, err
}

// findFTP looks a name up in its folder, which is what tells a link from what
// it leads to.
func findFTP(found []foundFile, name string) (fs.FileInfo, bool) {
	for _, f := range found {
		if f.name == name {
			return f, true
		}
	}
	return nil, false
}

func (l *ftpLink) lstat(full string) (info fs.FileInfo, err error) {
	err = l.browse(func(c *ftpConn) error {
		found, err := listFTP(c, path.Dir(full))
		if err != nil {
			return err
		}
		if f, ok := findFTP(found, path.Base(full)); ok {
			info = f
			return nil
		}
		// A hidden name may be missing from the list.
		info, err = statFTP(c, full)
		return err
	})
	return info, err
}

func (l *ftpLink) mkdir(full string) error {
	return l.browse(func(c *ftpConn) error { return c.MakeDir(full) })
}

func (l *ftpLink) rename(from, to string) error {
	return l.browse(func(c *ftpConn) error { return c.Rename(from, to) })
}

// ftpPlace is a folder on an FTP server as transfers use it. No caller holds
// one connection while it waits for another, or the few there are could all be
// held by callers that wait.
type ftpPlace struct {
	link   *ftpLink
	dir    string
	ctx    context.Context
	cancel context.CancelFunc

	mu       sync.Mutex
	held     map[*ftpConn]bool
	listings map[string]ftpListing
}

type ftpListing struct {
	at    time.Time
	found []foundFile
}

func (l *ftpLink) place(ctx context.Context, dir string) *ftpPlace {
	ctx, cancel := context.WithCancel(ctx)
	return &ftpPlace{link: l, dir: dir, ctx: ctx, cancel: cancel, held: map[*ftpConn]bool{}, listings: map[string]ftpListing{}}
}

func (p *ftpPlace) at(rel string) string { return path.Join(p.dir, rel) }

func (p *ftpPlace) take() (*ftpConn, error) {
	c, err := p.link.acquire(p.ctx)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	p.held[c] = true
	p.mu.Unlock()
	if p.ctx.Err() != nil {
		c.kill()
	}
	return c, nil
}

func (p *ftpPlace) give(c *ftpConn, err error) {
	p.mu.Lock()
	delete(p.held, c)
	p.mu.Unlock()
	p.link.release(c, err)
}

func (p *ftpPlace) do(fn func(*ftpConn) error) error {
	c, err := p.take()
	if err != nil {
		return err
	}
	err = fn(c)
	p.give(c, err)
	return err
}

// Close ends what is still going on.
func (p *ftpPlace) Close() error {
	p.cancel()
	p.mu.Lock()
	defer p.mu.Unlock()
	for c := range p.held {
		c.kill()
	}
	return nil
}

func (p *ftpPlace) Stat(rel string) (info fs.FileInfo, err error) {
	err = p.do(func(c *ftpConn) error { info, err = statFTP(c, p.at(rel)); return err })
	return info, err
}

func (p *ftpPlace) Lstat(rel string) (info fs.FileInfo, err error) {
	full := p.at(rel)
	dir := path.Dir(full)
	p.mu.Lock()
	known := p.listings[dir]
	p.mu.Unlock()
	err = p.do(func(c *ftpConn) error {
		if time.Since(known.at) > ftpListingAge {
			found, err := listFTP(c, dir)
			if err != nil {
				return err
			}
			known = ftpListing{time.Now(), found}
			p.mu.Lock()
			p.listings[dir] = known
			p.mu.Unlock()
		}
		// A list that is some seconds old still tells links from files, but
		// neither sizes nor what was made since.
		if f, ok := findFTP(known.found, path.Base(full)); ok && f.Mode()&fs.ModeSymlink != 0 {
			info = f
			return nil
		}
		info, err = statFTP(c, full)
		return err
	})
	return info, err
}

func (p *ftpPlace) ReadDir(rel string) (infos []fs.FileInfo, err error) {
	err = p.do(func(c *ftpConn) error {
		found, err := listFTP(c, p.at(rel))
		for _, f := range found {
			infos = append(infos, f)
		}
		return err
	})
	return infos, err
}

func (p *ftpPlace) Readlink(rel string) (string, error) {
	info, err := p.Lstat(rel)
	if err != nil {
		return "", err
	}
	if f, ok := info.(foundFile); ok && f.link != "" {
		return f.link, nil
	}
	return "", errors.New("the server does not say where this link leads")
}

func (p *ftpPlace) Mkdir(rel string) error {
	return p.do(func(c *ftpConn) error { return c.MakeDir(p.at(rel)) })
}

func (p *ftpPlace) Remove(rel string) error {
	return p.do(func(c *ftpConn) error { return c.Delete(p.at(rel)) })
}

func (p *ftpPlace) RemoveDir(rel string) error {
	// Some servers refuse to delete the folder they are in.
	return p.do(func(c *ftpConn) error {
		if err := c.ChangeDir(path.Dir(p.at(rel))); err != nil {
			return err
		}
		return c.RemoveDir(p.at(rel))
	})
}

func (p *ftpPlace) Symlink(string, string) error { return errors.New("FTP cannot create links") }

// Chmod does nothing: FTP has no standard way to say it, and what a server
// gives new files is what its administrator chose.
func (p *ftpPlace) Chmod(string, fs.FileMode) error { return nil }

func (p *ftpPlace) Chtimes(rel string, at time.Time) error {
	return p.do(func(c *ftpConn) error {
		if !c.IsSetTimeSupported() {
			return nil
		}
		return c.SetTime(p.at(rel), at.UTC())
	})
}

func (p *ftpPlace) Replace(old, new string) error {
	return p.do(func(c *ftpConn) error {
		err := c.Rename(p.at(old), p.at(new))
		if err == nil || isLost(err) {
			return err
		}
		// Not every server renames over a file.
		if err := c.Delete(p.at(new)); err != nil {
			return err
		}
		return c.Rename(p.at(old), p.at(new))
	})
}

func (p *ftpPlace) Place(old, new string) error {
	if _, err := p.Lstat(new); err == nil {
		return fs.ErrExist
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return p.do(func(c *ftpConn) error { return c.Rename(p.at(old), p.at(new)) })
}

func (p *ftpPlace) Open(rel string) (readerAt, error) { return &ftpReader{p: p, full: p.at(rel)}, nil }

func (p *ftpPlace) OpenPart(rel string, resume bool) (writerAt, error) {
	return &ftpWriter{p: p, full: p.at(rel), resume: resume}, nil
}

// Partial: what is cut off is a file that ends early, without gaps.
func (p *ftpPlace) Partial() {}

var errNotInOrder = errors.New("FTP only reads and writes in order")

// ftpReader is a download, read from wherever the first read starts.
type ftpReader struct {
	p    *ftpPlace
	full string

	mu   sync.Mutex
	c    *ftpConn
	resp *ftp.Response
	next int64
	end  error
}

func (r *ftpReader) ReadAt(data []byte, at int64) (int, error) {
	r.mu.Lock()
	c, resp, end := r.c, r.resp, r.end
	r.mu.Unlock()
	if end != nil {
		return 0, end
	}
	if resp == nil {
		var err error
		if c, err = r.p.take(); err != nil {
			return 0, err
		}
		if resp, err = c.RetrFrom(r.full, uint64(at)); err != nil {
			r.p.give(c, err)
			return 0, err
		}
		r.mu.Lock()
		r.c, r.resp, r.next = c, resp, at
		r.mu.Unlock()
	}
	if at != r.next {
		return 0, errNotInOrder
	}
	n := 0
	for n < len(data) {
		got, err := resp.Read(data[n:])
		n += got
		if err == nil {
			continue
		}
		// vsftpd ends an encrypted file without the goodbye TLS asks for. Either
		// way it is what the server then says that tells a whole file from a cut one.
		if err == io.EOF || errors.Is(err, io.ErrUnexpectedEOF) {
			if err = resp.Close(); err == nil {
				err = io.EOF
			}
		}
		r.next += int64(n)
		r.finish(err)
		return n, err
	}
	r.next += int64(n)
	return n, nil
}

func (r *ftpReader) finish(err error) {
	r.mu.Lock()
	c := r.c
	r.c, r.end = nil, err
	r.mu.Unlock()
	if c == nil {
		return
	}
	if !errors.Is(err, io.EOF) {
		// The rest of the file may still be on its way.
		c.kill()
	}
	if err == io.EOF {
		err = nil
	}
	r.p.give(c, err)
}

func (r *ftpReader) Close() error {
	r.finish(net.ErrClosed)
	return nil
}

// ftpWriter is an upload that starts wherever the first write does.
type ftpWriter struct {
	p      *ftpPlace
	full   string
	resume bool
	pipe   *io.PipeWriter
	done   chan error
	next   int64
}

func (w *ftpWriter) begin(at int64) error {
	c, err := w.p.take()
	if err != nil {
		return err
	}
	out, in := io.Pipe()
	w.pipe, w.done, w.next = in, make(chan error, 1), at
	go func() {
		err := c.StorFrom(w.full, out, uint64(at))
		w.p.give(c, err)
		stop := err
		if stop == nil {
			stop = io.ErrClosedPipe
		}
		_ = out.CloseWithError(stop)
		w.done <- err
	}()
	return nil
}

func (w *ftpWriter) WriteAt(data []byte, at int64) (int, error) {
	if w.pipe == nil {
		if err := w.begin(at); err != nil {
			return 0, err
		}
	}
	if at != w.next {
		return 0, errNotInOrder
	}
	n, err := w.pipe.Write(data)
	w.next += int64(n)
	return n, err
}

// Close waits for the server to say that it has everything.
func (w *ftpWriter) Close() error {
	if w.pipe == nil {
		if w.resume {
			return nil
		}
		if err := w.begin(0); err != nil {
			return err
		}
	}
	_ = w.pipe.Close()
	if err := <-w.done; err != nil {
		return fmt.Errorf("upload: %w", err)
	}
	return nil
}
