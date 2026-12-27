package databases

import (
	"context"
	"errors"
	"net"
	"os"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"
)

func TestMongoURIAccount(t *testing.T) {
	for uri, want := range map[string][3]string{
		"mongodb://mon:p%40ss%2F@10.0.0.1:27018/admin?replicaSet=rs0":       {"mon", "p@ss/", "mongodb://10.0.0.1:27018/admin?replicaSet=rs0"},
		"mongodb://mon:p@ss/w@a,b:1/":                                       {"mon", "p@ss/w", "mongodb://a,b:1"},
		"mongodb+srv://mon:<db_password>@c.x.mongodb.net/?w=majority":       {"mon", "", "mongodb+srv://c.x.mongodb.net/?w=majority"},
		"mongodb+srv://c.x.mongodb.net/shop?retryWrites=true&appName=C%201": {"", "", "mongodb+srv://c.x.mongodb.net/shop?retryWrites=true&appName=C%201"},
	} {
		in, secret := takeAccount(Instance{Engine: MongoDB, URI: uri}, nil)
		got := ""
		if secret != nil {
			got = *secret
		}
		if in.User != want[0] || got != want[1] || in.URI != want[2] {
			t.Errorf("%q %q %q", in.User, got, in.URI)
		}
	}
	// What was written must be read as the same.
	u, err := parseMongoURI("mongodb://h/")
	if err != nil {
		t.Fatal(err)
	}
	if back, err := parseMongoURI(u.write("a b+c", "p@s:/?%+ ü")); err != nil || back.User != "a b+c" || back.Password != "p@s:/?%+ ü" {
		t.Errorf("%+v %v", back, err)
	}
}

func TestMongoURIRefused(t *testing.T) {
	for _, uri := range []string{
		"postgres://mon:hidden@h/", "mongodb://", "mongodb://mon:hidden@/", "mongodb://mon:hidden@h:99999/", "mongodb+srv://mon:hidden@h.x.y:27017/", "mongodb+srv://mon:hidden@a.x.y,b.x.y/",
		"mongodb://mon:hidden@h/?tls", "mongodb://h/?tlsCertificateKeyFilePassword=hidden", "mongodb://h/?authMechanismProperties=AWS_SESSION_TOKEN:hidden",
	} {
		if _, err := normalize(Instance{Name: "x", Engine: MongoDB, URI: uri}); err == nil || strings.Contains(err.Error(), "hidden") {
			t.Errorf("%s: %v", uri, err)
		}
	}
	if _, err := normalize(Instance{Name: "x", Engine: MongoDB, URI: "mongodb://h/", TimeoutSeconds: 61}); err == nil {
		t.Error("a timeout of 61 seconds was taken")
	}
}

func TestMongoURIPlace(t *testing.T) {
	for uri, want := range map[string]struct {
		address    string
		whole, tls bool
	}{
		"mongodb+srv://c.x.y/":                              {"c.x.y", true, true},
		"mongodb+srv://c.x.y/?tls=false":                    {"c.x.y", true, false},
		"mongodb://h/":                                      {"h:27017", false, false},
		"mongodb://[::1]:5/?ssl=true":                       {"[::1]:5", false, true},
		"mongodb://a,b/":                                    {"a:27017", true, false},
		"mongodb://a/?replicaSet=rs0":                       {"a:27017", true, false},
		"mongodb://a/?directConnection=true&replicaSet=rs0": {"a:27017", false, false},
	} {
		in, err := normalize(Instance{Name: "x", Engine: MongoDB, URI: uri})
		if err != nil || in.address() != want.address || in.whole() != want.whole || in.encrypted() != want.tls {
			t.Errorf("%s: %s %v %v %v", uri, in.address(), in.whole(), in.encrypted(), err)
		}
	}
	// Another engine keeps none of it.
	in, err := normalize(Instance{Name: "x", Engine: Redis, Host: "h", URI: "mongodb://a/", TimeoutSeconds: 5})
	if err != nil || in.URI != "" || in.TimeoutSeconds != 0 || in.Port != 6379 {
		t.Errorf("%+v %v", in, err)
	}
}

func TestMongoURIPasswordIsNotSaved(t *testing.T) {
	keyring.MockInit()
	dir := t.TempDir()
	m := newManager(dir, Outside{}, Events{})
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer m.Shutdown()
	in, err := m.Save(Instance{Name: "x", Engine: MongoDB, URI: "mongodb://mon:hid%40den@127.0.0.1:1/", Paused: true}, nil)
	if err != nil || in.User != "mon" || strings.Contains(in.URI, "hid") {
		t.Fatalf("%+v %v", in, err)
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if data, _ := os.ReadFile(dir + "/" + f.Name()); strings.Contains(string(data), "hid") {
			t.Error("the password is in", f.Name())
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.secrets.memory[in.ID] != "hid@den" {
		t.Error("the password was lost")
	}
}

func TestMongoProblems(t *testing.T) {
	for text, want := range map[string]string{
		"server selection error: x { Last error: tls: failed to verify certificate: x509: unknown authority }": OutcomeTLS,
		"x { Last error: dial tcp: lookup a: no such host }":                                                   OutcomeDNS,
		"x { Last error: dial tcp 1.2.3.4:27017: i/o timeout }":                                                OutcomeTimeout,
		"x { Last error: dial tcp 1.2.3.4:27017: connect: connection refused }":                                OutcomeNetwork,
		"connection() error: auth error: unable to authenticate using mechanism":                               OutcomeAuth,
	} {
		e := &mongoEngine{in: Instance{Engine: MongoDB, URI: "mongodb://h/", User: "mon"}, secret: "hidden", dialer: &mongoDialer{}}
		if got := outcomeOf(e.problem(errors.New(text + " hidden"))); got != want {
			t.Errorf("%s: %s", text, got)
		}
		if strings.Contains(e.problem(errors.New(text+" hidden")).Error(), "hidden") {
			t.Error("the password is in the error")
		}
	}
	atlas := &mongoEngine{in: Instance{Engine: MongoDB, URI: "mongodb+srv://c.x.mongodb.net/"}, dialer: &mongoDialer{}}
	if text := atlas.problem(errors.New("x { Last error: i/o timeout }")).Error(); !strings.Contains(text, "Network Access") {
		t.Error(text)
	}
	if err := dnsFailure(&net.DNSError{Err: "no such host", Name: "_mongodb._tcp.x", IsNotFound: true}); outcomeOf(err) != OutcomeDNS {
		t.Error(err)
	}
}
