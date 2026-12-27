package servers

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// ftpServer is a small real FTP server on a temporary folder.
type ftpServer struct {
	addr *net.TCPAddr
	root string
	tls  *tls.Config
	// implicit is TLS from the first byte.
	implicit bool
	// most is how many control connections it takes, 0 for any number.
	most int
	// noHidden refuses "LIST -a".
	noHidden bool
	// slow waits after each block of a file.
	slow time.Duration

	mu    sync.Mutex
	conns map[net.Conn]bool
	// budget, when set, is how many uploaded bytes arrive before all drops.
	budget atomic.Int64
	logins atomic.Int32
}

func newFTPServer(t *testing.T, setup func(*ftpServer)) *ftpServer {
	t.Helper()
	s := &ftpServer{root: t.TempDir(), conns: map[net.Conn]bool{}}
	if setup != nil {
		setup(s)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.addr = ln.Addr().(*net.TCPAddr)
	t.Cleanup(func() { _ = ln.Close(); s.dropAll() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			s.mu.Lock()
			s.conns[c] = true
			full := s.most > 0 && len(s.conns) > s.most
			s.mu.Unlock()
			go func() {
				defer func() { s.mu.Lock(); delete(s.conns, c); s.mu.Unlock(); _ = c.Close() }()
				if full {
					_, _ = io.WriteString(c, "421 Too many connections\r\n")
					return
				}
				s.serve(c)
			}()
		}
	}()
	return s
}

func (s *ftpServer) dropAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		_ = c.Close()
	}
}

func testCertificate(t *testing.T) *tls.Config {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "ftp.test"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	raw, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{raw}, PrivateKey: key}}, MinVersion: tls.VersionTLS12}
}

func (s *ftpServer) serve(conn net.Conn) {
	if s.implicit {
		conn = tls.Server(conn, s.tls)
	}
	in := bufio.NewReader(conn)
	say := func(format string, args ...any) { _, _ = fmt.Fprintf(conn, format+"\r\n", args...) }
	cwd, from, user := "/", "", ""
	var rest int64
	var passive net.Listener
	defer func() {
		if passive != nil {
			_ = passive.Close()
		}
	}()
	real := func(arg string) string {
		if !path.IsAbs(arg) {
			arg = path.Join(cwd, arg)
		}
		return filepath.Join(s.root, path.Clean(arg))
	}
	data := func(fn func(net.Conn) error) {
		c, err := passive.Accept()
		if err != nil {
			say("425 No data connection")
			return
		}
		raw := c
		s.mu.Lock()
		s.conns[raw] = true
		s.mu.Unlock()
		defer func() { s.mu.Lock(); delete(s.conns, raw); s.mu.Unlock() }()
		say("150 Go")
		if s.tls != nil {
			c = tls.Server(c, s.tls)
		}
		err = fn(c)
		_ = c.Close()
		if err != nil {
			say("426 %v", err)
			return
		}
		say("226 Done")
	}
	result := func(code int, err error) {
		if err != nil {
			say("550 %v", err)
		} else {
			say("%d OK", code)
		}
	}
	say("220 test")
	for {
		line, err := in.ReadString('\n')
		if err != nil {
			return
		}
		cmd, arg, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		switch cmd {
		case "AUTH":
			if s.tls == nil {
				say("502 No TLS here")
				continue
			}
			say("234 TLS")
			conn = tls.Server(conn, s.tls)
			in = bufio.NewReader(conn)
		case "USER":
			user = arg
			say("331 Password")
		case "PASS":
			if user != "me" || arg != "f7p" {
				say("530 Login incorrect")
				continue
			}
			s.logins.Add(1)
			say("230 In")
		case "FEAT":
			say("211-Features\r\n SIZE\r\n MDTM\r\n MFMT\r\n REST STREAM\r\n211 End")
		case "TYPE", "OPTS", "PBSZ", "PROT", "NOOP":
			say("200 OK")
		case "PWD":
			say("257 \"%s\" is here", cwd)
		case "CWD":
			info, err := os.Stat(real(arg))
			if err != nil || !info.IsDir() {
				say("550 No such folder")
				continue
			}
			cwd = path.Join(cwd, arg)
			if path.IsAbs(arg) {
				cwd = path.Clean(arg)
			}
			say("250 OK")
		case "EPSV":
			if passive != nil {
				_ = passive.Close()
			}
			passive, _ = net.Listen("tcp", "127.0.0.1:0")
			say("229 Passive (|||%d|)", passive.Addr().(*net.TCPAddr).Port)
		case "LIST":
			if arg != "" && s.noHidden {
				say("550 %s: no such file", arg)
				continue
			}
			infos, _ := os.ReadDir(real("."))
			data(func(c net.Conn) error {
				for _, e := range infos {
					info, err := e.Info()
					if err != nil || arg == "" && strings.HasPrefix(e.Name(), ".") {
						continue
					}
					name := e.Name()
					if to, err := os.Readlink(real(name)); err == nil {
						name += " -> " + to
					}
					mode := strings.Replace(info.Mode().String(), "L", "l", 1)
					_, _ = fmt.Fprintf(c, "%s 1 me me %d %s %s\r\n", mode, info.Size(), info.ModTime().UTC().Format("Jan _2 15:04"), name)
				}
				return nil
			})
		case "SIZE":
			info, err := os.Stat(real(arg))
			if err != nil || !info.Mode().IsRegular() {
				say("550 Not a file")
				continue
			}
			say("213 %d", info.Size())
		case "MDTM":
			info, err := os.Stat(real(arg))
			if err != nil {
				say("550 Not a file")
				continue
			}
			say("213 %s", info.ModTime().UTC().Format("20060102150405"))
		case "MFMT":
			at, name, _ := strings.Cut(arg, " ")
			when, err := time.Parse("20060102150405", at)
			if err == nil {
				err = os.Chtimes(real(name), when, when)
			}
			result(213, err)
		case "REST":
			rest, _ = strconv.ParseInt(arg, 10, 64)
			say("350 From there")
		case "RETR":
			at := rest
			rest = 0
			f, err := os.Open(real(arg))
			if err != nil {
				say("550 %v", err)
				continue
			}
			data(func(c net.Conn) error {
				defer f.Close()
				_, _ = f.Seek(at, io.SeekStart)
				return s.copy(c, f, false)
			})
		case "STOR":
			at := rest
			rest = 0
			flags := os.O_WRONLY | os.O_CREATE
			if at == 0 {
				flags |= os.O_TRUNC
			}
			f, err := os.OpenFile(real(arg), flags, 0o644)
			if err != nil {
				say("553 %v", err)
				continue
			}
			data(func(c net.Conn) error {
				defer f.Close()
				_, _ = f.Seek(at, io.SeekStart)
				return s.copy(f, c, true)
			})
		case "RNFR":
			from = arg
			say("350 To where")
		case "RNTO":
			result(250, os.Rename(real(from), real(arg)))
		case "DELE", "RMD":
			result(250, os.Remove(real(arg)))
		case "MKD":
			result(257, os.Mkdir(real(arg), 0o755))
		default:
			say("502 %s is not known", cmd)
		}
	}
}

func (s *ftpServer) copy(to io.Writer, from io.Reader, up bool) error {
	buf := make([]byte, 32<<10)
	for {
		n, err := from.Read(buf)
		if n > 0 {
			if _, err := to.Write(buf[:n]); err != nil {
				return err
			}
			if left := s.budget.Load(); up && left > 0 && s.budget.Add(-int64(n)) <= 0 {
				s.budget.Store(0)
				s.dropAll()
				return io.ErrClosedPipe
			}
			time.Sleep(s.slow)
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}
