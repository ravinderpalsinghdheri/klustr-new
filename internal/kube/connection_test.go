package kube

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/rest"
)

func jwt(claims string) string {
	enc := base64.RawURLEncoding.EncodeToString
	return enc([]byte(`{"alg":"none"}`)) + "." + enc([]byte(claims)) + ".sig"
}

func selfSigned(t *testing.T, notAfter time.Time) (tls.Certificate, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "test"},
		NotBefore:    notAfter.Add(-time.Hour),
		NotAfter:     notAfter,
		DNSNames:     []string{"elsewhere.test"},
		IsCA:         true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key},
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func TestCheckConnection(t *testing.T) {
	good := versionServer(t, "v1.31.0")
	notKube := versionServer(t, "")
	plain := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(plain.Close)
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	// Like a default cluster: /version is public, everything else is not.
	anonymous := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"gitVersion":"v1.31.0"}`)
			return
		}
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"User \"system:anonymous\" cannot create resource"}`)
	}))
	t.Cleanup(anonymous.Close)

	withCert := func(notAfter time.Time) (string, []byte) {
		cert, ca := selfSigned(t, notAfter)
		srv := httptest.NewUnstartedServer(http.NotFoundHandler())
		srv.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
		srv.StartTLS()
		t.Cleanup(srv.Close)
		return srv.URL, ca
	}
	expiredURL, expiredCA := withCert(time.Now().Add(-time.Hour))
	otherURL, otherCA := withCert(time.Now().Add(time.Hour))
	goodTLS := rest.TLSClientConfig{CAData: serverCA(good)}
	expiredToken := jwt(fmt.Sprintf(`{"exp":%d}`, time.Now().Add(-time.Hour).Unix()))

	for name, tc := range map[string]struct {
		cfg             rest.Config
		status, message string
	}{
		"connected":         {rest.Config{Host: good.URL, BearerToken: "good", TLSClientConfig: goodTLS}, ConnectionConnected, "accepted"},
		"wrong token":       {rest.Config{Host: good.URL, BearerToken: "s3cret", TLSClientConfig: goodTLS}, ConnectionFailed, "rejected the credentials"},
		"expired token":     {rest.Config{Host: good.URL, BearerToken: expiredToken, TLSClientConfig: goodTLS}, ConnectionFailed, "token in the kubeconfig expired on"},
		"no credentials":    {rest.Config{Host: anonymous.URL}, ConnectionFailed, "no credentials it recognizes"},
		"unknown authority": {rest.Config{Host: good.URL, BearerToken: "good", TLSClientConfig: rest.TLSClientConfig{CAData: otherCA}}, ConnectionFailed, "not signed by the authority"},
		"expired server":    {rest.Config{Host: expiredURL, TLSClientConfig: rest.TLSClientConfig{CAData: expiredCA}}, ConnectionFailed, "certificate is expired"},
		"other address":     {rest.Config{Host: otherURL, TLSClientConfig: rest.TLSClientConfig{CAData: otherCA}}, ConnectionFailed, "different address"},
		"plain HTTP":        {rest.Config{Host: strings.Replace(plain.URL, "http:", "https:", 1)}, ConnectionFailed, "does not use HTTPS"},
		"not Kubernetes":    {rest.Config{Host: notKube.URL, BearerToken: "good", TLSClientConfig: rest.TLSClientConfig{CAData: serverCA(notKube)}}, ConnectionFailed, "did not answer like"},
		"refused":           {rest.Config{Host: gone.URL}, ConnectionDisconnected, "could not be reached"},
		"unknown host":      {rest.Config{Host: "https://klustr.invalid"}, ConnectionDisconnected, ""},
	} {
		t.Run(name, func(t *testing.T) {
			got := checkConnection(context.Background(), &tc.cfg)
			if got.Status != tc.status || !strings.Contains(got.Message, tc.message) {
				t.Errorf("got %+v", got)
			}
			if tc.cfg.BearerToken != "good" && tc.cfg.BearerToken != "" && strings.Contains(got.Message+got.Detail, tc.cfg.BearerToken) {
				t.Error("the result exposes the token")
			}
			if (got.err() == nil) != (tc.status == ConnectionConnected) {
				t.Errorf("err = %v", got.err())
			}
		})
	}
}

func TestCheckConnectionTimeout(t *testing.T) {
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	if got := checkConnection(ctx, &rest.Config{Host: "http://127.0.0.1:1"}); got.Status != ConnectionDisconnected {
		t.Errorf("got %+v", got)
	}
}

func TestExpiredClientCertificateIsNamed(t *testing.T) {
	_, certPEM := selfSigned(t, time.Now().Add(-time.Hour))
	when, what := credentialExpiry(&rest.Config{TLSClientConfig: rest.TLSClientConfig{CertData: certPEM}})
	if what != "client certificate" || !when.Before(time.Now()) {
		t.Errorf("got %v, %q", when, what)
	}
}
