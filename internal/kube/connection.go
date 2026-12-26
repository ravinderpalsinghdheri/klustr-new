package kube

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"maps"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

const (
	// ConnectionConnected: the API server answered and accepted the credentials.
	ConnectionConnected = "connected"
	// ConnectionDisconnected: the API server could not be reached at all.
	ConnectionDisconnected = "disconnected"
	// ConnectionFailed: something answered, but the certificate, credentials or
	// response were wrong.
	ConnectionFailed = "failed"

	anonymousUser = "system:anonymous"

	reachabilityTimeout = 5 * time.Second
)

// ConnectionResult is the outcome of a connection test. Message is written for
// the user; Detail is the underlying error and never holds a credential.
type ConnectionResult struct {
	Status  string `json:"status"`
	Version string `json:"version"`
	Message string `json:"message"`
	Detail  string `json:"detail"`
}

func (r ConnectionResult) err() error {
	switch {
	case r.Status == ConnectionConnected:
		return nil
	case r.Detail == "":
		return errors.New(r.Message)
	}
	return fmt.Errorf("%s (%s)", r.Message, r.Detail)
}

// TestConnection checks a context Klustr already lists.
func (m *ClientManager) TestConnection(ctx context.Context, contextName string) ConnectionResult {
	m.waitEnvReady(ctx)
	cfg, err := m.restConfig(contextName)
	if err != nil {
		return ConnectionResult{Status: ConnectionFailed, Message: "The kubeconfig cannot be used.", Detail: err.Error()}
	}
	return checkConnection(ctx, cfg)
}

// TestKubeconfig checks a kubeconfig that is not stored yet. The error is for
// a kubeconfig that is not valid; a failed connection is a result.
func (m *ClientManager) TestKubeconfig(ctx context.Context, src KubeconfigSource, contextName string) (*ConnectionResult, error) {
	m.waitEnvReady(ctx)
	cfg, err := loadContext(src, contextName)
	if err != nil {
		return nil, err
	}
	result := checkKubeconfig(ctx, cfg)
	return &result, nil
}

// TestReachability checks only that this computer can open a TCP connection to
// a context's API server, as telnet would. No credential is used.
func (m *ClientManager) TestReachability(ctx context.Context, contextName string) ConnectionResult {
	m.waitEnvReady(ctx)
	cfg, err := m.restConfig(contextName)
	if err != nil {
		return ConnectionResult{Status: ConnectionDisconnected, Message: "The kubeconfig cannot be used.", Detail: err.Error()}
	}
	return checkReachability(ctx, cfg)
}

// TestKubeconfigReachability is TestReachability for a kubeconfig that is not
// stored yet.
func (m *ClientManager) TestKubeconfigReachability(ctx context.Context, src KubeconfigSource, contextName string) (*ConnectionResult, error) {
	m.waitEnvReady(ctx)
	kubeconfig, err := loadContext(src, contextName)
	if err != nil {
		return nil, err
	}
	cfg, err := clientcmd.NewNonInteractiveClientConfig(*kubeconfig, kubeconfig.CurrentContext, &clientcmd.ConfigOverrides{}, nil).ClientConfig()
	if err != nil {
		return nil, err
	}
	result := checkReachability(ctx, cfg)
	return &result, nil
}

func checkReachability(ctx context.Context, cfg *rest.Config) ConnectionResult {
	addr, err := apiServerAddress(cfg)
	if err != nil {
		return ConnectionResult{Status: ConnectionDisconnected, Message: "The API server address in the kubeconfig is not valid.", Detail: err.Error()}
	}
	dialer := net.Dialer{Timeout: reachabilityTimeout}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		message := unreachableMessage(err, addr)
		if cfg.Proxy != nil {
			message += " The kubeconfig uses a proxy, which this direct test skips."
		}
		return ConnectionResult{Status: ConnectionDisconnected, Message: message, Detail: err.Error()}
	}
	_ = conn.Close()
	return ConnectionResult{Status: ConnectionConnected, Message: "TCP connection to " + addr + " succeeded."}
}

// ClusterEndpoint is where a context's API server listens. It holds nothing
// else of the kubeconfig.
type ClusterEndpoint struct {
	Context string `json:"context"`
	Cluster string `json:"cluster"`
	Host    string `json:"host"`
	Port    int    `json:"port"`
	// Proxy marks a cluster kubectl reaches through a proxy, which a direct
	// connection says little about.
	Proxy bool `json:"proxy"`
	// Problem says why there is no host.
	Problem string `json:"problem"`
}

// ClusterEndpoints lists the API server of every visible context, by name.
func (m *ClientManager) ClusterEndpoints() ([]ClusterEndpoint, error) {
	raw, err := loadVisibleConfig(m.loadingRules(), m.clustersDir)
	if err != nil {
		return nil, err
	}
	endpoints := make([]ClusterEndpoint, 0, len(raw.Contexts))
	for _, name := range slices.Sorted(maps.Keys(raw.Contexts)) {
		kctx := raw.Contexts[name]
		endpoint := ClusterEndpoint{Context: name, Cluster: kctx.Cluster}
		if id := addedClusterID(m.clustersDir, kctx.LocationOfOrigin); id != "" {
			endpoint.Cluster = unscopedEntryName(kctx.Cluster, id)
		}
		if cluster := raw.Clusters[kctx.Cluster]; cluster == nil || cluster.Server == "" {
			endpoint.Problem = "The kubeconfig names no API server."
		} else {
			endpoint.Proxy = cluster.ProxyURL != ""
			host, port, err := apiServerHostPort(cluster)
			if err != nil {
				// The error may quote a URL with a password in it.
				endpoint.Problem = "The API server address in the kubeconfig is not valid."
			}
			endpoint.Host, endpoint.Port = host, port
		}
		endpoints = append(endpoints, endpoint)
	}
	return endpoints, nil
}

func apiServerHostPort(cluster *clientcmdapi.Cluster) (string, int, error) {
	addr, err := apiServerAddress(&rest.Config{Host: cluster.Server, TLSClientConfig: rest.TLSClientConfig{
		CAFile: cluster.CertificateAuthority, CAData: cluster.CertificateAuthorityData, Insecure: cluster.InsecureSkipTLSVerify,
	}})
	if err != nil {
		return "", 0, err
	}
	host, portText, err := net.SplitHostPort(addr)
	if err != nil {
		return "", 0, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		return "", 0, err
	}
	return host, port, nil
}

// apiServerAddress returns the host:port of the API server, with the scheme's
// default port when the kubeconfig names none.
func apiServerAddress(cfg *rest.Config) (string, error) {
	u, _, err := rest.DefaultServerUrlFor(cfg)
	if err != nil {
		return "", err
	}
	if u.Hostname() == "" {
		return "", fmt.Errorf("no host in %q", u.Redacted())
	}
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	return net.JoinHostPort(u.Hostname(), port), nil
}

func unreachableMessage(err error, addr string) string {
	var (
		dns     *net.DNSError
		timeout net.Error
	)
	switch {
	case errors.As(err, &dns):
		return "The address of " + addr + " could not be found. Check the network or VPN."
	case errors.Is(err, syscall.ECONNREFUSED):
		return addr + " refused the connection. Check that the API server is running."
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &timeout) && timeout.Timeout():
		return addr + " did not answer in time. Check the network, VPN or firewall."
	}
	return addr + " cannot be reached. Check the network or VPN."
}

func checkKubeconfig(ctx context.Context, cfg *clientcmdapi.Config) ConnectionResult {
	restCfg, err := clientcmd.NewNonInteractiveClientConfig(*cfg, cfg.CurrentContext, &clientcmd.ConfigOverrides{}, nil).ClientConfig()
	if err != nil {
		return ConnectionResult{Status: ConnectionFailed, Message: "The kubeconfig cannot be used.", Detail: err.Error()}
	}
	return checkConnection(ctx, restCfg)
}

func checkConnection(ctx context.Context, cfg *rest.Config) ConnectionResult {
	timeout := pingTimeout
	if cfg.ExecProvider != nil {
		timeout = execPingTimeout
	}
	// The HTTP timeout does not interrupt a credential command that hangs.
	ctx, cancel := context.WithTimeout(ctx, timeout+time.Second)
	defer cancel()

	version, err := pingServer(ctx, cfg, timeout)
	if err != nil {
		return connectionError(err, cfg)
	}
	if version.GitVersion == "" {
		// Any web server can answer /version with some JSON.
		return ConnectionResult{Status: ConnectionFailed, Message: "The server did not answer like a Kubernetes API server."}
	}

	// /version is usually open to anonymous requests, so it says nothing about
	// the credentials. Every authenticated user may review their own access.
	reviewCfg := *cfg
	reviewCfg.Timeout = timeout
	cs, err := kubernetes.NewForConfig(&reviewCfg)
	if err != nil {
		return connectionError(err, cfg)
	}
	_, err = canResourceVerb(ctx, cs, schema.GroupVersionResource{Version: "v1", Resource: "pods"}, "default", "list")
	switch {
	case apierrors.IsForbidden(err) && strings.Contains(err.Error(), anonymousUser):
		return ConnectionResult{
			Status:  ConnectionFailed,
			Message: "The API server is reachable, but the kubeconfig has no credentials it recognizes.",
			Detail:  err.Error(),
		}
	case err != nil && !apierrors.IsForbidden(err):
		return connectionError(err, cfg)
	}
	return ConnectionResult{
		Status:  ConnectionConnected,
		Version: version.GitVersion,
		Message: "The API server accepted the credentials.",
	}
}

func connectionError(err error, cfg *rest.Config) ConnectionResult {
	status, message := classifyConnectionError(err, cfg)
	return ConnectionResult{Status: status, Message: message, Detail: err.Error()}
}

func classifyConnectionError(err error, cfg *rest.Config) (status, message string) {
	text := err.Error()
	var (
		unknownCA x509.UnknownAuthorityError
		invalid   x509.CertificateInvalidError
		hostname  x509.HostnameError
		verify    *tls.CertificateVerificationError
		dns       *net.DNSError
		op        *net.OpError
		timeout   net.Error
	)
	switch {
	case apierrors.IsUnauthorized(err):
		if when, what := credentialExpiry(cfg); !when.IsZero() && when.Before(time.Now()) {
			return ConnectionFailed, fmt.Sprintf("The %s in the kubeconfig expired on %s.", what, when.Local().Format("2 Jan 2006 15:04"))
		}
		return ConnectionFailed, "The API server rejected the credentials. They may be wrong, revoked or expired."
	case apierrors.IsForbidden(err):
		return ConnectionFailed, "The API server is reachable, but this user is not allowed to use it."
	// client-go's prefix for a failed exec plugin.
	case strings.Contains(text, "getting credentials: "):
		return ConnectionFailed, "The credential command in the kubeconfig failed."
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		return ConnectionFailed, "The API server's certificate is expired or not valid yet. Check this computer's clock too."
	case errors.As(err, &unknownCA):
		return ConnectionFailed, "The API server's certificate is not signed by the authority in the kubeconfig."
	case errors.As(err, &hostname):
		return ConnectionFailed, "The API server's certificate is for a different address."
	case errors.As(err, &invalid), errors.As(err, &verify):
		return ConnectionFailed, "The API server's certificate is not valid."
	case strings.Contains(text, "remote error: tls: "):
		return ConnectionFailed, "The API server refused the client certificate."
	case strings.Contains(text, "server gave HTTP response to HTTPS client"):
		return ConnectionFailed, "The server does not use HTTPS on this port."
	case errors.As(err, &dns):
		return ConnectionDisconnected, "The API server's address could not be found. Check the network or VPN."
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &timeout) && timeout.Timeout():
		return ConnectionDisconnected, "The API server did not answer in time. Check the network or VPN."
	case errors.As(err, &op):
		return ConnectionDisconnected, "The API server could not be reached. Check that it is running, and the network or VPN."
	}
	return ConnectionFailed, "The connection failed."
}

// credentialExpiry reads when the config's client certificate or token ends,
// so a rejection can name the cause. Zero when it does not say.
func credentialExpiry(cfg *rest.Config) (when time.Time, what string) {
	data := cfg.CertData
	if len(data) == 0 && cfg.CertFile != "" {
		data, _ = os.ReadFile(cfg.CertFile)
	}
	if block, _ := pem.Decode(data); block != nil {
		if cert, err := x509.ParseCertificate(block.Bytes); err == nil {
			return cert.NotAfter, "client certificate"
		}
	}
	if parts := strings.Split(cfg.BearerToken, "."); len(parts) == 3 {
		var claims struct {
			Exp int64 `json:"exp"`
		}
		payload, err := base64.RawURLEncoding.DecodeString(parts[1])
		if err == nil && json.Unmarshal(payload, &claims) == nil && claims.Exp > 0 {
			return time.Unix(claims.Exp, 0), "token"
		}
	}
	return time.Time{}, ""
}
