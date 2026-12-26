package servers

import (
	"fmt"
	"net"
	"os"
	"syscall"
	"testing"
)

func TestCheckPort(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port

	for _, host := range []string{" 127.0.0.1 ", "localhost"} {
		check, err := CheckPort(t.Context(), host, port, 5)
		if err != nil || check.Result != PortOpen || check.Address != "127.0.0.1" || check.Millis < 0 || check.CheckedAt == "" {
			t.Errorf("open port on %q = %+v, %v", host, check, err)
		}
	}
	_ = listener.Close()
	if check, err := CheckPort(t.Context(), "127.0.0.1", port, 5); err != nil || check.Result != PortRefused || check.Millis < 0 {
		t.Errorf("closed port = %+v, %v", check, err)
	}

	for _, bad := range []struct {
		host          string
		port, timeout int
	}{{"", 22, 5}, {"https://example.com", 22, 5}, {"a b", 22, 5}, {"10.0.0.1:22", 22, 5}, {"h", 0, 5}, {"h", 65536, 5}, {"h", 22, 0}, {"h", 22, 61}} {
		if check, err := CheckPort(t.Context(), bad.host, bad.port, bad.timeout); err == nil {
			t.Errorf("%+v was checked: %+v", bad, check)
		}
	}
}

func TestPortResult(t *testing.T) {
	dial := func(err error) error { return &net.OpError{Op: "dial", Net: "tcp", Err: err} }
	for want, errs := range map[string][]error{
		PortOpen:        {nil},
		PortRefused:     {dial(os.NewSyscallError("connect", syscall.ECONNREFUSED)), dial(wsaRefused)},
		PortTimeout:     {dial(os.ErrDeadlineExceeded), dial(os.NewSyscallError("connect", syscall.ETIMEDOUT)), dial(wsaTimedOut)},
		PortNoAddress:   {dial(&net.DNSError{IsNotFound: true}), dial(&net.DNSError{IsTimeout: true})},
		PortUnreachable: {dial(os.NewSyscallError("connect", syscall.EHOSTUNREACH)), fmt.Errorf("other")},
	} {
		for _, err := range errs {
			if got, _ := portResult(err, 5); got != want {
				t.Errorf("%v = %q, want %q", err, got, want)
			}
		}
	}
}
