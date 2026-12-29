package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

// PublicIP is the address internet services see this computer's traffic come
// from. Behind a VPN, proxy or corporate gateway it is theirs, not
// necessarily the one the ISP assigned.
type PublicIP struct {
	// IP is "" when it could not be found; Error then says why.
	IP string `json:"ip"`
	// Family is "IPv4" or "IPv6".
	Family string `json:"family"`
	// Source is the service that answered.
	Source    string `json:"source"`
	CheckedAt string `json:"checkedAt"`
	Error     string `json:"error"`
}

// The services are asked in order, IPv4 first; IPv6 only when no IPv4 route
// works. Each answers with the bare address in plain text.
var (
	publicIPv4Endpoints = []string{"https://api.ipify.org", "https://ipv4.icanhazip.com"}
	publicIPv6Endpoints = []string{"https://api6.ipify.org", "https://ipv6.icanhazip.com"}
)

const (
	publicIPTimeout = 5 * time.Second
	// A found address is kept this long; a failure only briefly, so a network
	// that comes back is noticed.
	publicIPTTL       = 15 * time.Minute
	publicIPRetryTTL  = time.Minute
	publicIPMinForced = 10 * time.Second
	publicIPMaxBody   = 64
)

// PublicIPFinder asks an HTTPS service for this computer's public address,
// and keeps the answer. It sends a plain GET and nothing about any server.
type PublicIPFinder struct {
	v4, v6    []string
	now       func() time.Time
	transport func(network string) http.RoundTripper

	mu      sync.Mutex
	cached  PublicIP
	at      time.Time
	pending chan struct{}
}

func NewPublicIPFinder() *PublicIPFinder {
	return &PublicIPFinder{v4: publicIPv4Endpoints, v6: publicIPv6Endpoints, now: time.Now, transport: pinnedTransport}
}

// pinnedTransport dials only over network, tcp4 or tcp6, so the service sees
// the address of that family.
func pinnedTransport(network string) http.RoundTripper {
	dialer := &net.Dialer{Timeout: publicIPTimeout}
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = http.ProxyFromEnvironment
	t.DialContext = func(ctx context.Context, _, addr string) (net.Conn, error) {
		return dialer.DialContext(ctx, network, addr)
	}
	return t
}

// Get returns the public address, asking again only when the kept one is old
// or force is set. Forced asks closer together than publicIPMinForced get the
// kept answer; asks at the same time share one request.
func (f *PublicIPFinder) Get(ctx context.Context, force bool) PublicIP {
	f.mu.Lock()
	if wait := f.pending; wait != nil {
		f.mu.Unlock()
		select {
		case <-wait:
			// The request that was under way answered; use it.
			f.mu.Lock()
			defer f.mu.Unlock()
			return f.cached
		case <-ctx.Done():
			return PublicIP{Error: ctx.Err().Error()}
		}
	}
	if !f.at.IsZero() {
		age := f.now().Sub(f.at)
		ttl := publicIPTTL
		if f.cached.IP == "" {
			ttl = publicIPRetryTTL
		}
		if age < ttl && (!force || age < publicIPMinForced) {
			defer f.mu.Unlock()
			return f.cached
		}
	}
	done := make(chan struct{})
	f.pending = done
	f.mu.Unlock()

	out := f.lookup(ctx)

	f.mu.Lock()
	f.cached, f.at, f.pending = out, f.now(), nil
	f.mu.Unlock()
	close(done)
	return out
}

func (f *PublicIPFinder) lookup(ctx context.Context) PublicIP {
	var problems []string
	for _, family := range []struct {
		network, name string
		endpoints     []string
	}{{"tcp4", "IPv4", f.v4}, {"tcp6", "IPv6", f.v6}} {
		client := &http.Client{
			Timeout:   publicIPTimeout,
			Transport: f.transport(family.network),
			// An answer from elsewhere than asked is not trusted.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
		for _, endpoint := range family.endpoints {
			ip, err := askPublicIP(ctx, client, endpoint, family.name == "IPv6")
			host := endpointHost(endpoint)
			if err != nil {
				problems = append(problems, fmt.Sprintf("%s: %v", host, err))
				continue
			}
			return PublicIP{IP: ip, Family: family.name, Source: host, CheckedAt: f.now().UTC().Format(time.RFC3339)}
		}
	}
	return PublicIP{CheckedAt: f.now().UTC().Format(time.RFC3339), Error: "No public IP service answered (" + strings.Join(problems, "; ") + ")"}
}

func endpointHost(endpoint string) string {
	if u, err := url.Parse(endpoint); err == nil && u.Host != "" {
		return u.Host
	}
	return endpoint
}

func askPublicIP(ctx context.Context, client *http.Client, endpoint string, v6 bool) (string, error) {
	if !strings.HasPrefix(endpoint, "https://") {
		return "", errors.New("only HTTPS is used")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Nemesis")
	req.Header.Set("Accept", "text/plain")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("answered %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, publicIPMaxBody+1))
	if err != nil {
		return "", err
	}
	if len(body) > publicIPMaxBody {
		return "", errors.New("the answer is not an address")
	}
	return validPublicIP(strings.TrimSpace(string(body)), v6)
}

// validPublicIP accepts only an address of the family asked for that can be
// seen on the internet: no private, loopback, link-local or unspecified one.
func validPublicIP(text string, v6 bool) (string, error) {
	addr, err := netip.ParseAddr(text)
	if err != nil || addr.Zone() != "" {
		return "", errors.New("the answer is not an address")
	}
	addr = addr.Unmap()
	if addr.Is6() != v6 {
		return "", errors.New("the answer is an address of the other family")
	}
	if !addr.IsGlobalUnicast() || addr.IsPrivate() {
		return "", fmt.Errorf("%s is not a public address", addr)
	}
	return addr.String(), nil
}
