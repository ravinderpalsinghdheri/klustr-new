package servers

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// testServer is a real SSH server in the test process. It runs commands with
// sh, with a directory of stand-ins first on PATH, so sudo, systemctl and the
// package managers never reach the machine running the tests.
type testServer struct {
	stop   func()
	served int

	addr     *net.TCPAddr
	bin      string
	home     string
	mu       sync.Mutex
	logins   int
	signer   ssh.Signer
	password string
	key      ssh.PublicKey
	// ca, when set, is who may sign user certificates.
	ca    ssh.PublicKey
	conns []net.Conn
	// budget, when set, is how many bytes SFTP clients may still send before
	// every connection drops.
	budget atomic.Int64

	// greeting is sent instead of SSH, banner before the sign-in, and noFiles
	// refuses SFTP.
	greeting, banner string
	noFiles          bool
}

type meteredChannel struct {
	ssh.Channel
	ts *testServer
}

func (c meteredChannel) Read(p []byte) (int, error) {
	n, err := c.Channel.Read(p)
	if left := c.ts.budget.Load(); left > 0 && c.ts.budget.Add(-int64(n)) <= 0 {
		c.ts.budget.Store(0)
		c.ts.dropAll()
	}
	return n, err
}

const stub = "#!/bin/sh\necho \"$(basename \"$0\") $*\" >> \"$HOME/calls\"\n"

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("the test server runs the Linux scripts")
	}
	ts := &testServer{bin: t.TempDir(), home: t.TempDir(), signer: newSigner(t), password: "s3cret"}
	for _, name := range []string{"systemctl", "shutdown", "journalctl", "apt", "apt-get", "dnf", "yum", "zypper", "apk", "pacman"} {
		ts.stub(t, name, "")
	}
	// No password asked for, and the command runs as the current user.
	ts.stub(t, "sudo", "shift; exec \"$@\"")
	ts.addr = &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)}
	ts.listen(t)
	return ts
}

// listen opens the port, the same one again after stop.
func (ts *testServer) listen(t *testing.T) {
	t.Helper()
	ln, err := net.Listen("tcp", ts.addr.String())
	if err != nil {
		t.Fatal(err)
	}
	ts.addr, ts.stop = ln.Addr().(*net.TCPAddr), func() { _ = ln.Close(); ts.dropAll() }
	t.Cleanup(ts.stop)
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			ts.mu.Lock()
			ts.conns = append(ts.conns, nc)
			ts.mu.Unlock()
			go ts.serve(nc)
		}
	}()
}

// live counts the connections the server still holds.
func (ts *testServer) live() int {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.served
}

func (ts *testServer) dropAll() {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	for _, c := range ts.conns {
		_ = c.Close()
	}
	ts.conns = nil
}

func (ts *testServer) loginCount() int {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.logins
}

func (ts *testServer) stub(t *testing.T, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(ts.bin, name), []byte(stub+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

func (ts *testServer) calls() string {
	raw, _ := os.ReadFile(filepath.Join(ts.home, "calls"))
	return string(raw)
}

func newSigner(t *testing.T) ssh.Signer {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	return signer
}

func (ts *testServer) serve(nc net.Conn) {
	ts.mu.Lock()
	if ts.greeting != "" {
		_, _ = io.WriteString(nc, ts.greeting)
		_ = nc.Close()
		ts.mu.Unlock()
		return
	}
	banner, noFiles := ts.banner, ts.noFiles
	cfg := &ssh.ServerConfig{
		BannerCallback: func(ssh.ConnMetadata) string { return banner },
		PasswordCallback: func(_ ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			ts.mu.Lock()
			defer ts.mu.Unlock()
			ts.logins++
			if string(pw) != ts.password {
				return nil, errors.New("wrong password")
			}
			return nil, nil
		},
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if _, ok := key.(*ssh.Certificate); ok && ts.ca != nil {
				checker := ssh.CertChecker{IsUserAuthority: func(by ssh.PublicKey) bool { return string(by.Marshal()) == string(ts.ca.Marshal()) }}
				return checker.Authenticate(meta, key)
			}
			if ts.key == nil || string(key.Marshal()) != string(ts.key.Marshal()) {
				return nil, errors.New("unknown key")
			}
			return nil, nil
		},
	}
	cfg.AddHostKey(ts.signer)
	ts.mu.Unlock()
	conn, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		return
	}
	ts.mu.Lock()
	ts.served++
	ts.mu.Unlock()
	defer func() { ts.mu.Lock(); ts.served--; ts.mu.Unlock() }()
	go ssh.DiscardRequests(reqs)
	for nch := range chans {
		ch, creqs, err := nch.Accept()
		if err != nil {
			return
		}
		go ts.session(ch, creqs, sshConnection(conn), noFiles)
	}
}

// sshConnection is what sshd puts in SSH_CONNECTION.
func sshConnection(conn ssh.ConnMetadata) string {
	from, to := conn.RemoteAddr().(*net.TCPAddr), conn.LocalAddr().(*net.TCPAddr)
	return fmt.Sprintf("%s %d %s %d", from.IP, from.Port, to.IP, to.Port)
}

func (ts *testServer) session(ch ssh.Channel, reqs <-chan *ssh.Request, connection string, noFiles bool) {
	for req := range reqs {
		var cmd *exec.Cmd
		switch req.Type {
		case "exec":
			cmd = exec.Command("sh", "-c", string(req.Payload[4:]))
		case "shell":
			cmd = exec.Command("sh")
		case "subsystem":
			if noFiles {
				_ = req.Reply(false, nil)
				continue
			}
			_ = req.Reply(true, nil)
			srv, err := sftp.NewServer(meteredChannel{ch, ts}, sftp.WithServerWorkingDirectory(ts.home))
			if err == nil {
				go func() { _ = srv.Serve(); _ = ch.Close() }()
			}
			continue
		default:
			_ = req.Reply(req.Type == "pty-req" || req.Type == "window-change", nil)
			continue
		}
		_ = req.Reply(true, nil)
		cmd.Env = []string{"PATH=" + ts.bin + ":" + os.Getenv("PATH"), "HOME=" + ts.home, "SSH_CONNECTION=" + connection}
		stdin, _ := cmd.StdinPipe()
		cmd.Stdout, cmd.Stderr = ch, ch.Stderr()
		go func() { _, _ = io.Copy(stdin, ch); _ = stdin.Close() }()
		go func() {
			_ = cmd.Run()
			_, _ = ch.SendRequest("exit-status", false, binary.BigEndian.AppendUint32(nil, uint32(cmd.ProcessState.ExitCode())))
			_ = ch.Close()
		}()
	}
}

// writeKey stores a private key, encrypted when passphrase is set.
func writeKey(t *testing.T, passphrase string) (string, ssh.PublicKey) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var block *pem.Block
	if passphrase == "" {
		block, err = ssh.MarshalPrivateKey(private, "test")
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(private, "test", []byte(passphrase))
	}
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "id_test")
	if err := os.WriteFile(path, pem.EncodeToMemory(block), 0o600); err != nil {
		t.Fatal(err)
	}
	key, err := ssh.NewPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	return path, key
}

// connected returns a manager signed in to ts, and the server's id.
func connected(t *testing.T, ts *testServer) (*Manager, string) {
	t.Helper()
	m := testManager(t)
	s := addServer(t, m, ts, Server{Name: "web", User: "me", Auth: AuthPassword}, ts.password)
	st, err := m.Check(t.Context(), s.ID, false)
	if err != nil || st.State != StateHostKey {
		t.Fatalf("first check = %+v, %v; want the host key question", st, err)
	}
	if err := m.TrustHostKey(s.ID, st.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	return m, s.ID
}

func testManager(t *testing.T) *Manager {
	t.Helper()
	// Away from the known_hosts, keys and agent of whoever runs the tests.
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("SSH_AUTH_SOCK", "")
	m := newManagerAt(t.TempDir())
	t.Cleanup(m.Shutdown)
	return m
}

func addServer(t *testing.T, m *Manager, ts *testServer, s Server, secret string) Server {
	t.Helper()
	s.Host, s.Port = ts.addr.IP.String(), ts.addr.Port
	added, err := m.Add(s, secret)
	if err != nil {
		t.Fatal(err)
	}
	return added
}

func has(t *testing.T, got, want string) {
	t.Helper()
	if !strings.Contains(got, want) {
		t.Errorf("got %q, want it to contain %q", got, want)
	}
}
