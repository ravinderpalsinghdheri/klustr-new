package servers

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A fake public IP service: it answers with what reply says, over HTTPS.
type ipService struct {
	*httptest.Server
	hits   atomic.Int32
	agents sync.Map
}

func newIPService(t *testing.T, reply func(w http.ResponseWriter)) *ipService {
	t.Helper()
	s := &ipService{}
	s.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.hits.Add(1)
		s.agents.Store(r.UserAgent(), r.URL.RawQuery)
		reply(w)
	}))
	t.Cleanup(s.Close)
	return s
}

func plainText(body string) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) { _, _ = w.Write([]byte(body)) }
}

type ipClock struct {
	mu sync.Mutex
	at time.Time
}

func (c *ipClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *ipClock) advance(d time.Duration) {
	c.mu.Lock()
	c.at = c.at.Add(d)
	c.mu.Unlock()
}

// finder asks the fake services; networks records which family each request
// was pinned to.
func finder(v4, v6 []string, trusted *httptest.Server, networks *[]string) (*PublicIPFinder, *ipClock) {
	c := &ipClock{at: time.Date(2026, 12, 29, 9, 0, 0, 0, time.UTC)}
	var mu sync.Mutex
	f := &PublicIPFinder{v4: v4, v6: v6, now: c.now, transport: func(network string) http.RoundTripper {
		mu.Lock()
		*networks = append(*networks, network)
		mu.Unlock()
		// The fake listens on loopback IPv4 whatever the family asked.
		return trusted.Client().Transport
	}}
	return f, c
}

func TestPublicIPPrefersIPv4AndSendsNothingAboutServers(t *testing.T) {
	svc := newIPService(t, plainText("203.0.113.7\n"))
	var networks []string
	f, _ := finder([]string{svc.URL}, []string{svc.URL}, svc.Server, &networks)
	got := f.Get(context.Background(), false)
	if got.IP != "203.0.113.7" || got.Family != "IPv4" || got.Error != "" || got.CheckedAt == "" || !strings.HasPrefix(got.Source, "127.0.0.1:") {
		t.Fatalf("got %+v", got)
	}
	if strings.Join(networks, ",") != "tcp4" {
		t.Fatalf("asked over %v, want only tcp4", networks)
	}
	svc.agents.Range(func(agent, query any) bool {
		if agent != "Nemesis" || query != "" {
			t.Errorf("sent user agent %q, query %q", agent, query)
		}
		return true
	})
}

func TestPublicIPFallsBackToTheNextServiceThenIPv6(t *testing.T) {
	broken := newIPService(t, func(w http.ResponseWriter) { w.WriteHeader(http.StatusServiceUnavailable) })
	private := newIPService(t, plainText("192.168.1.10"))
	v6 := newIPService(t, plainText("2001:db8::1"))
	var networks []string
	f, _ := finder([]string{broken.URL, private.URL}, []string{v6.URL}, v6.Server, &networks)
	// Each fake has its own certificate; trust them all.
	f.transport = func(network string) http.RoundTripper {
		networks = append(networks, network)
		return multiTrust(broken, private, v6)
	}
	got := f.Get(context.Background(), false)
	if got.IP != "2001:db8::1" || got.Family != "IPv6" {
		t.Fatalf("got %+v", got)
	}
	if strings.Join(networks, ",") != "tcp4,tcp6" {
		t.Fatalf("asked over %v", networks)
	}
}

func TestPublicIPSaysWhyWhenNoServiceAnswers(t *testing.T) {
	bad := newIPService(t, plainText("<html>hello</html>"))
	var networks []string
	f, _ := finder([]string{bad.URL, "http://plain.example"}, []string{bad.URL}, bad.Server, &networks)
	got := f.Get(context.Background(), false)
	if got.IP != "" || !strings.Contains(got.Error, "not an address") || !strings.Contains(got.Error, "only HTTPS") {
		t.Fatalf("got %+v", got)
	}
}

func TestPublicIPRefusesRedirects(t *testing.T) {
	svc := newIPService(t, func(w http.ResponseWriter) {
		w.Header().Set("Location", "https://example.com/")
		w.WriteHeader(http.StatusFound)
	})
	var networks []string
	f, _ := finder([]string{svc.URL}, nil, svc.Server, &networks)
	if got := f.Get(context.Background(), false); got.IP != "" || !strings.Contains(got.Error, "302") {
		t.Fatalf("got %+v", got)
	}
}

func TestPublicIPTimesOut(t *testing.T) {
	release := make(chan struct{})
	svc := newIPService(t, func(http.ResponseWriter) { <-release })
	defer close(release)
	var networks []string
	f, _ := finder([]string{svc.URL}, nil, svc.Server, &networks)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	began := time.Now()
	got := f.Get(ctx, false)
	if got.IP != "" || got.Error == "" || time.Since(began) > 3*time.Second {
		t.Fatalf("got %+v after %s", got, time.Since(began))
	}
}

func TestPublicIPIsKeptAndAskedAgainOnlyWhenDue(t *testing.T) {
	answer := atomic.Value{}
	answer.Store("203.0.113.7")
	svc := newIPService(t, func(w http.ResponseWriter) { _, _ = w.Write([]byte(answer.Load().(string))) })
	var networks []string
	f, c := finder([]string{svc.URL}, nil, svc.Server, &networks)
	ctx := context.Background()
	f.Get(ctx, false)
	answer.Store("198.51.100.4")
	if got := f.Get(ctx, false); got.IP != "203.0.113.7" || svc.hits.Load() != 1 {
		t.Fatalf("not kept: %+v, %d requests", got, svc.hits.Load())
	}
	// Refresh pressed again at once keeps the answer.
	if f.Get(ctx, true); svc.hits.Load() != 1 {
		t.Fatalf("a forced ask right away should not go out: %d", svc.hits.Load())
	}
	c.advance(publicIPMinForced)
	if got := f.Get(ctx, true); got.IP != "198.51.100.4" || svc.hits.Load() != 2 {
		t.Fatalf("forced: %+v, %d requests", got, svc.hits.Load())
	}
	c.advance(publicIPTTL)
	answer.Store("203.0.113.9")
	if got := f.Get(ctx, false); got.IP != "203.0.113.9" || svc.hits.Load() != 3 {
		t.Fatalf("expired: %+v, %d requests", got, svc.hits.Load())
	}
}

func TestPublicIPFailureIsRetriedSoon(t *testing.T) {
	up := atomic.Bool{}
	svc := newIPService(t, func(w http.ResponseWriter) {
		if !up.Load() {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte("203.0.113.7"))
	})
	var networks []string
	f, c := finder([]string{svc.URL}, nil, svc.Server, &networks)
	ctx := context.Background()
	if got := f.Get(ctx, false); got.IP != "" {
		t.Fatalf("got %+v", got)
	}
	up.Store(true)
	if got := f.Get(ctx, false); got.IP != "" {
		t.Fatal("a failure is kept for a moment")
	}
	c.advance(publicIPRetryTTL)
	if got := f.Get(ctx, false); got.IP != "203.0.113.7" {
		t.Fatalf("got %+v", got)
	}
}

func TestPublicIPAsksAtTheSameTimeShareOneRequest(t *testing.T) {
	release := make(chan struct{})
	svc := newIPService(t, func(w http.ResponseWriter) {
		<-release
		_, _ = w.Write([]byte("203.0.113.7"))
	})
	var networks []string
	f, _ := finder([]string{svc.URL}, nil, svc.Server, &networks)
	var wg sync.WaitGroup
	results := make([]string, 5)
	for i := range results {
		wg.Go(func() { results[i] = f.Get(context.Background(), true).IP })
	}
	for svc.hits.Load() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if svc.hits.Load() != 1 || strings.Join(results, ",") != strings.Repeat("203.0.113.7,", 4)+"203.0.113.7" {
		t.Fatalf("%d requests, results %v", svc.hits.Load(), results)
	}
}

func TestValidPublicIP(t *testing.T) {
	for _, tc := range []struct {
		in   string
		v6   bool
		want string
	}{
		{"203.0.113.7", false, "203.0.113.7"},
		{"::ffff:203.0.113.7", false, "203.0.113.7"},
		{"2001:db8::1", true, "2001:db8::1"},
		{"10.0.0.1", false, ""},
		{"192.168.1.10", false, ""},
		{"127.0.0.1", false, ""},
		{"169.254.1.1", false, ""},
		{"0.0.0.0", false, ""},
		{"fe80::1", true, ""},
		{"fd00::1", true, ""},
		{"2001:db8::1", false, ""},
		{"203.0.113.7", true, ""},
		{"fe80::1%eth0", true, ""},
		{"not an ip", false, ""},
	} {
		got, err := validPublicIP(tc.in, tc.v6)
		if got != tc.want || (tc.want == "") != (err != nil) {
			t.Errorf("validPublicIP(%q, %v) = %q, %v; want %q", tc.in, tc.v6, got, err, tc.want)
		}
	}
}

// multiTrust trusts the certificates of every fake service.
func multiTrust(services ...*ipService) http.RoundTripper {
	roots := x509.NewCertPool()
	for _, s := range services {
		roots.AddCert(s.Certificate())
	}
	return &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
}
