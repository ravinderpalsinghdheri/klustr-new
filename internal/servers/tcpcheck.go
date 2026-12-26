package servers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http/httptrace"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	PortOpen        = "open"
	PortRefused     = "refused"
	PortTimeout     = "timeout"
	PortNoAddress   = "dns"
	PortUnreachable = "unreachable"

	maxPortTimeout = 60
)

// PortCheck is what a TCP connection from this computer to a port came to. It
// says nothing about the application behind the port.
type PortCheck struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	// Address is the IP address tried last, "" when the name has none.
	Address string `json:"address"`
	Result  string `json:"result"`
	// Message says why the connection failed.
	Message string `json:"message"`
	// Millis is how long the connection took to open or fail, without the name
	// lookup. -1 when none was tried.
	Millis    float64 `json:"millis"`
	CheckedAt string  `json:"checkedAt"`
}

// Winsock's own codes, which the syscall constants do not match on Windows.
const (
	wsaTimedOut = syscall.Errno(10060)
	wsaRefused  = syscall.Errno(10061)
)

// CheckPort opens a TCP connection and closes it again without sending
// anything. An error means the input cannot be checked.
func CheckPort(ctx context.Context, host string, port, timeoutSeconds int) (PortCheck, error) {
	host = strings.TrimSpace(host)
	if inner, ok := strings.CutPrefix(host, "["); ok {
		host = strings.TrimSuffix(inner, "]")
	}
	switch {
	case host == "":
		return PortCheck{}, errors.New("enter an IP address or host name")
	case strings.ContainsAny(host, " \t/@,*?!|[]") || hasControl(host) || len(host) > 253,
		strings.Contains(host, ":") && !strings.Contains(host, "::") && strings.Count(host, ":") != 7:
		return PortCheck{}, fmt.Errorf("%q is not an IP address or host name", host)
	case port < 1 || port > 65535:
		return PortCheck{}, errors.New("enter a port from 1 to 65535")
	case timeoutSeconds < 1 || timeoutSeconds > maxPortTimeout:
		return PortCheck{}, fmt.Errorf("the timeout must be 1 to %d seconds", maxPortTimeout)
	}
	check := PortCheck{Host: host, Port: port, Millis: -1}

	// A name with several addresses is tried on more than one, partly at once.
	var mu sync.Mutex
	started := map[string]time.Time{}
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		ConnectStart: func(_, addr string) {
			mu.Lock()
			defer mu.Unlock()
			started[addr] = time.Now()
			check.Address = addr
		},
	})
	dialer := net.Dialer{Timeout: time.Duration(timeoutSeconds) * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	ended := time.Now()

	mu.Lock()
	defer mu.Unlock()
	if err == nil {
		check.Address = conn.RemoteAddr().String()
		_ = conn.Close()
	}
	if at, ok := started[check.Address]; ok {
		check.Millis = float64(ended.Sub(at).Microseconds()) / 1000
	}
	if ip, _, splitErr := net.SplitHostPort(check.Address); splitErr == nil {
		check.Address = ip
	}
	check.Result, check.Message = portResult(err, timeoutSeconds)
	check.CheckedAt = now()
	return check, nil
}

func portResult(err error, timeoutSeconds int) (result, message string) {
	var (
		dns     *net.DNSError
		timeout net.Error
	)
	switch {
	case err == nil:
		return PortOpen, ""
	case errors.As(err, &dns) && dns.IsNotFound:
		return PortNoAddress, "No IP address was found for this host name. Check the spelling."
	case errors.As(err, &dns):
		return PortNoAddress, "The host name could not be looked up. Check the DNS server, network or VPN."
	case errors.Is(err, syscall.ECONNREFUSED), errors.Is(err, wsaRefused):
		return PortRefused, "The host refused the connection. The port is closed, or a firewall rejects it."
	case errors.Is(err, wsaTimedOut), errors.As(err, &timeout) && timeout.Timeout():
		return PortTimeout, fmt.Sprintf("No answer within %d seconds. The host is off, or a firewall drops the connection.", timeoutSeconds)
	}
	return PortUnreachable, "The host cannot be reached from this computer. Check the network or VPN."
}
