package kube

import (
	"context"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"k8s.io/client-go/tools/clientcmd"
)

// versionServer answers /version for one bearer token, as an API server does.
func versionServer(t *testing.T, version string) *httptest.Server {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"kind":"SelfSubjectAccessReview","apiVersion":"authorization.k8s.io/v1","status":{"allowed":true}}`)
			return
		}
		if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer good"); !ok || strings.Contains(token, ".") {
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","code":401}`)
			return
		}
		fmt.Fprintf(w, `{"gitVersion":%q,"platform":"linux/amd64"}`, version)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func serverCA(srv *httptest.Server) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})
}

// kubeadmConfig uses the names every kubeadm cluster shares.
func kubeadmConfig(server, caLine, token string) string {
	return fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: kubernetes-admin@kubernetes
clusters:
- name: kubernetes
  cluster: {server: %q, %s}
users:
- name: kubernetes-admin
  user: {token: %s}
contexts:
- name: kubernetes-admin@kubernetes
  context: {cluster: kubernetes, user: kubernetes-admin, namespace: shop}
`, server, caLine, token)
}

func embeddedCA(srv *httptest.Server) string {
	return "certificate-authority-data: " + base64.StdEncoding.EncodeToString(serverCA(srv))
}

// newClustersManager isolates the manager from the real user's kubeconfig and
// configuration directory.
func newClustersManager(t *testing.T, ownKubeconfig string) (*ClientManager, string) {
	t.Helper()
	home := t.TempDir()
	own := filepath.Join(home, "own-config")
	if ownKubeconfig != "" {
		if err := os.WriteFile(own, []byte(ownKubeconfig), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, k := range []string{"HOME", "XDG_CONFIG_HOME", "AppData", "LocalAppData", "USERPROFILE"} {
		t.Setenv(k, home)
	}
	t.Setenv("KUBECONFIG", own)
	return readyManager(), own
}

func readyManager() *ClientManager {
	m := NewClientManager()
	m.envOnce.Do(func() { close(m.envReady) })
	return m
}

func contextsByName(t *testing.T, m *ClientManager) map[string]ContextInfo {
	t.Helper()
	kc, err := m.Kubeconfig()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]ContextInfo{}
	for _, c := range kc.Contexts {
		out[c.Name] = c
	}
	return out
}

func addedFiles(t *testing.T, m *ClientManager) []string {
	t.Helper()
	entries, err := os.ReadDir(m.clustersDir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	out := []string{}
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

const kubeadmContext = "kubernetes-admin@kubernetes"

func TestAddClusterKeepsClashingNamesApart(t *testing.T) {
	one, two, mine := versionServer(t, "v1.31.0"), versionServer(t, "v1.32.0"), versionServer(t, "v1.30.0")
	ownConfig := kubeadmConfig(mine.URL, embeddedCA(mine), "good")
	m, ownPath := newClustersManager(t, ownConfig)

	for name, srv := range map[string]*httptest.Server{"one": one, "two": two} {
		src := KubeconfigSource{Content: kubeadmConfig(srv.URL, embeddedCA(srv), "good")}
		if _, err := m.AddCluster(context.Background(), src, kubeadmContext, name); err != nil {
			t.Fatalf("add %s: %v", name, err)
		}
	}

	// A restart must find the same clusters.
	for _, mgr := range []*ClientManager{m, readyManager()} {
		got := contextsByName(t, mgr)
		if len(got) != 3 {
			t.Fatalf("contexts = %v", got)
		}
		for name, want := range map[string]struct {
			server, version string
			added           bool
		}{
			"one":          {one.URL, "v1.31.0", true},
			"two":          {two.URL, "v1.32.0", true},
			kubeadmContext: {mine.URL, "v1.30.0", false},
		} {
			c := got[name]
			if c.Server != want.server || c.Added != want.added || c.Cluster != "kubernetes" || c.User != "kubernetes-admin" || c.Namespace != "shop" {
				t.Errorf("%s = %+v", name, c)
			}
			v, err := mgr.Ping(context.Background(), name)
			if err != nil || v.GitVersion != want.version {
				t.Errorf("ping %s = %v, %v", name, v, err)
			}
		}
	}
	if after, _ := os.ReadFile(ownPath); string(after) != ownConfig {
		t.Error("the user's own kubeconfig changed")
	}
	if runtime.GOOS != "windows" {
		for _, name := range addedFiles(t, m) {
			info, err := os.Stat(filepath.Join(m.clustersDir, name))
			if err != nil || info.Mode().Perm() != 0o600 {
				t.Errorf("%s mode = %v, %v", name, info.Mode(), err)
			}
		}
	}
}

func TestAddClusterStoresNothingUnlessTheServerAnswers(t *testing.T) {
	srv := versionServer(t, "v1.31.0")
	notKube := versionServer(t, "")
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	for name, tc := range map[string]struct{ content, newName, wantErr string }{
		"unreachable":      {kubeadmConfig(down.URL, "insecure-skip-tls-verify: true", "good"), "new", "could not be reached"},
		"bad credentials":  {kubeadmConfig(srv.URL, embeddedCA(srv), "bad"), "new", "rejected the credentials"},
		"untrusted server": {kubeadmConfig(srv.URL, "insecure-skip-tls-verify: false", "good"), "new", "not signed by the authority"},
		"not Kubernetes":   {kubeadmConfig(notKube.URL, embeddedCA(notKube), "good"), "new", "did not answer like"},
		"bad server URL":   {kubeadmConfig("example.test:6443", "insecure-skip-tls-verify: true", "good"), "new", "not an http(s) URL"},
		"name in use":      {kubeadmConfig(srv.URL, embeddedCA(srv), "good"), "mine", "already exists"},
		"empty name":       {kubeadmConfig(srv.URL, embeddedCA(srv), "good"), "", "required"},
		"line break":       {kubeadmConfig(srv.URL, embeddedCA(srv), "good"), "a\nb", "control characters"},
	} {
		t.Run(name, func(t *testing.T) {
			own := strings.ReplaceAll(kubeadmConfig(srv.URL, embeddedCA(srv), "good"), kubeadmContext, "mine")
			m, _ := newClustersManager(t, own)
			_, err := m.AddCluster(context.Background(), KubeconfigSource{Content: tc.content}, kubeadmContext, tc.newName)
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("err = %v, want %q", err, tc.wantErr)
			}
			if files := addedFiles(t, m); len(files) != 0 {
				t.Errorf("stored %v", files)
			}
		})
	}
}

func TestAddClusterFromFileEmbedsRelativeCertificates(t *testing.T) {
	srv := versionServer(t, "v1.31.0")
	m, _ := newClustersManager(t, "")
	dir := t.TempDir()
	caPath := filepath.Join(dir, "ca.crt")
	if err := os.WriteFile(caPath, serverCA(srv), 0o600); err != nil {
		t.Fatal(err)
	}
	content := kubeadmConfig(srv.URL, "certificate-authority: ca.crt", "good")
	path := filepath.Join(dir, "kubeconfig.yaml")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := m.AddCluster(context.Background(), KubeconfigSource{Path: path}, kubeadmContext, "lab"); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Ping(context.Background(), "lab"); err != nil {
		t.Errorf("ping without the source folder: %v", err)
	}

	got, err := m.InspectKubeconfig(KubeconfigSource{Content: content}, "")
	if err != nil {
		t.Fatal(err)
	}
	if p := got.Contexts[0].Problem; !strings.Contains(p, "relative path") {
		t.Errorf("pasted problem = %q", p)
	}
}

func TestInspectKubeconfig(t *testing.T) {
	m, _ := newClustersManager(t, strings.ReplaceAll(kubeadmConfig("https://mine.test", "insecure-skip-tls-verify: true", "x"), kubeadmContext, "prod"))
	got, err := m.InspectKubeconfig(KubeconfigSource{Content: `apiVersion: v1
kind: Config
current-context: prod
clusters:
- name: c
  cluster: {server: "https://c.test", insecure-skip-tls-verify: true}
users:
- name: u
  user: {exec: {apiVersion: client.authentication.k8s.io/v1, interactiveMode: Never, command: aws, args: [eks, get-token, --token, abc, --client-secret=xyz, --region, eu]}}
contexts:
- name: prod
  context: {cluster: c, user: u}
- name: orphan
  context: {cluster: gone, user: u}
`}, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Contexts) != 2 || got.CurrentContext != "prod" {
		t.Fatalf("got %+v", got)
	}
	orphan, prod := got.Contexts[0], got.Contexts[1]
	if orphan.Problem == "" {
		t.Error("a context without its cluster passed validation")
	}
	if prod.Problem != "" || prod.SuggestedName != "prod-2" || prod.ExecCommand != "aws eks get-token --token *** --client-secret=*** --region eu" || !prod.Insecure {
		t.Errorf("prod = %+v", prod)
	}

	for name, content := range map[string]string{
		"empty":       "  \n",
		"not YAML":    "a: b: c",
		"other kind":  "apiVersion: v1\nkind: Pod\nmetadata: {name: x}",
		"no contexts": "apiVersion: v1\nkind: Config\n",
	} {
		if _, err := m.InspectKubeconfig(KubeconfigSource{Content: content}, ""); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := m.InspectKubeconfig(KubeconfigSource{Path: t.TempDir()}, ""); err == nil {
		t.Error("a folder was accepted")
	}
}

func TestRenameAndRemoveCluster(t *testing.T) {
	srv := versionServer(t, "v1.31.0")
	m, _ := newClustersManager(t, strings.ReplaceAll(kubeadmConfig(srv.URL, embeddedCA(srv), "good"), kubeadmContext, "mine"))
	src := KubeconfigSource{Content: kubeadmConfig(srv.URL, embeddedCA(srv), "good2")}
	if _, err := m.AddCluster(context.Background(), src, kubeadmContext, "old"); err != nil {
		t.Fatal(err)
	}
	if err := m.SetCredentialMapping("old", "aws-vault", "work"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Clientset("old"); err != nil {
		t.Fatal(err)
	}

	if err := m.RenameContext("old", "mine"); err == nil {
		t.Error("renamed over an existing context")
	}
	if err := m.RemoveCluster("mine"); err == nil {
		t.Error("removed a context of the user's own kubeconfig")
	}

	m.SetReadOnly("old", true)
	changed := 0
	m.SetOnChange(func(c ContextChange) {
		if c.Kind == contextsChangedKind {
			changed++
		}
	})
	if err := m.RenameContext("old", "new"); err != nil {
		t.Fatal(err)
	}
	got := contextsByName(t, m)
	if _, ok := got["old"]; ok || !got["new"].Added || got["new"].Server != srv.URL {
		t.Errorf("after rename: %v", got)
	}
	if _, ok := m.cache["old"]; ok {
		t.Error("the old name kept its client")
	}
	if m.assertWritable("new") == nil || m.assertWritable("old") != nil {
		t.Error("read-only mode did not follow the rename")
	}
	if mapping, ok := m.creds.mapping("new"); !ok || mapping.Profile != "work" || m.creds.hasMapping("old") {
		t.Error("the credential mapping did not follow the rename")
	}
	if _, err := m.Ping(context.Background(), "new"); err != nil {
		t.Errorf("ping after rename: %v", err)
	}

	if err := m.RemoveCluster("new"); err != nil {
		t.Fatal(err)
	}
	if got := contextsByName(t, m); len(got) != 1 {
		t.Errorf("after remove: %v", got)
	}
	if files := addedFiles(t, m); len(files) != 0 {
		t.Errorf("left %v", files)
	}
	if m.creds.hasMapping("new") {
		t.Error("the credential mapping outlived the cluster")
	}
	if changed != 2 {
		t.Errorf("announced %d changes, want 2", changed)
	}
}

func TestBrokenAddedFileDoesNotHideOtherContexts(t *testing.T) {
	m, _ := newClustersManager(t, kubeadmConfig("https://mine.test", "insecure-skip-tls-verify: true", "x"))
	if err := os.MkdirAll(m.clustersDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(m.clustersDir, "broken.yaml"), []byte("a: b: c"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := contextsByName(t, readyManager()); len(got) != 1 {
		t.Errorf("contexts = %v", got)
	}
}

func TestAddedKubeconfigSetsNoCurrentContext(t *testing.T) {
	cfg, err := clientcmd.Load([]byte(kubeadmConfig("https://c.test", "insecure-skip-tls-verify: true", "x")))
	if err != nil {
		t.Fatal(err)
	}
	if got := addedKubeconfig(cfg, "id", "new").CurrentContext; got != "" {
		t.Errorf("current-context = %q", got)
	}
}

func detectDuplicates(t *testing.T) {
	t.Helper()
	refuseDuplicateClusters = true
	t.Cleanup(func() { refuseDuplicateClusters = false })
}

func TestSameClusterCanBeAddedAgain(t *testing.T) {
	srv := versionServer(t, "v1.31.0")
	m, _ := newClustersManager(t, kubeadmConfig(srv.URL, embeddedCA(srv), "good"))
	same := KubeconfigSource{Content: kubeadmConfig(srv.URL, embeddedCA(srv), "good")}
	got, err := m.InspectKubeconfig(same, "")
	if err != nil || got.Contexts[0].Problem != "" || got.Contexts[0].SuggestedName != kubeadmContext+"-2" {
		t.Fatalf("inspection = %+v, %v", got, err)
	}
	if _, err := m.AddCluster(context.Background(), same, kubeadmContext, kubeadmContext); err == nil {
		t.Error("accepted a context name already in use")
	}
	for _, name := range []string{"copy", "copy-2"} {
		if _, err := m.AddCluster(context.Background(), same, kubeadmContext, name); err != nil {
			t.Fatal(err)
		}
	}
	if got := contextsByName(t, m); len(got) != 3 {
		t.Errorf("contexts = %v", got)
	}
}

func TestDuplicateClusterIsRefused(t *testing.T) {
	detectDuplicates(t)
	srv := versionServer(t, "v1.31.0")
	m, _ := newClustersManager(t, strings.ReplaceAll(kubeadmConfig(srv.URL, embeddedCA(srv), "good"), kubeadmContext, "mine"))
	same := KubeconfigSource{Content: kubeadmConfig(srv.URL+"/", embeddedCA(srv), "good")}
	if _, err := m.AddCluster(context.Background(), same, kubeadmContext, "copy"); err == nil || !strings.Contains(err.Error(), `already in Infrastructure as "mine"`) {
		t.Errorf("err = %v", err)
	}
	if files := addedFiles(t, m); len(files) != 0 {
		t.Errorf("stored %v", files)
	}
	got, err := m.InspectKubeconfig(same, "")
	if err != nil || !strings.Contains(got.Contexts[0].Problem, "already in Infrastructure") {
		t.Errorf("inspection = %+v, %v", got, err)
	}
	// Another user of the same cluster is a different entry.
	other := KubeconfigSource{Content: kubeadmConfig(srv.URL, embeddedCA(srv), "good2")}
	if _, err := m.AddCluster(context.Background(), other, kubeadmContext, "copy"); err != nil {
		t.Error(err)
	}
}

func TestReplaceKubeconfigKeepsTheEntry(t *testing.T) {
	detectDuplicates(t)
	one, two := versionServer(t, "v1.31.0"), versionServer(t, "v1.32.0")
	m, _ := newClustersManager(t, strings.ReplaceAll(kubeadmConfig(one.URL, embeddedCA(one), "good"), kubeadmContext, "mine"))
	add := KubeconfigSource{Content: kubeadmConfig(one.URL, embeddedCA(one), "good2")}
	if _, err := m.AddCluster(context.Background(), add, kubeadmContext, "lab"); err != nil {
		t.Fatal(err)
	}
	before := addedFiles(t, m)
	replace := func(name, server, ca, token string) error {
		return m.ReplaceKubeconfig(context.Background(), name, KubeconfigSource{Content: kubeadmConfig(server, ca, token)}, kubeadmContext)
	}

	for name, err := range map[string]error{
		"bad credentials": replace("lab", two.URL, embeddedCA(two), "bad"),
		"copy of another": replace("lab", one.URL, embeddedCA(one), "good"),
	} {
		if err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if got := contextsByName(t, m)["lab"].Server; got != one.URL {
		t.Fatalf("a refused replacement changed the server to %s", got)
	}

	if err := replace("lab", two.URL, embeddedCA(two), "good"); err != nil {
		t.Fatal(err)
	}
	// Saving the same kubeconfig again is not a duplicate of itself.
	if err := replace("lab", two.URL, embeddedCA(two), "good"); err != nil {
		t.Error(err)
	}
	if v, err := m.Ping(context.Background(), "lab"); err != nil || v.GitVersion != "v1.32.0" {
		t.Errorf("ping = %v, %v", v, err)
	}
	if after := addedFiles(t, m); len(after) != 1 || after[0] != before[0] {
		t.Errorf("files %v became %v", before, after)
	}
}

func TestOwnContextIsRenamedAndReplacedWithoutTouchingItsFile(t *testing.T) {
	one, two := versionServer(t, "v1.31.0"), versionServer(t, "v1.32.0")
	ownText := strings.ReplaceAll(kubeadmConfig(one.URL, embeddedCA(one), "good"), "namespace: shop",
		`namespace: shop, extensions: [{name: context_info, extension: {provider: minikube}}]`)
	m, own := newClustersManager(t, ownText)
	ping := func(name, version string) {
		t.Helper()
		if v, err := m.Ping(context.Background(), name); err != nil || v.GitVersion != version {
			t.Errorf("ping %s = %v, %v; want %s", name, v, err, version)
		}
	}
	only := func(name, replaces string) {
		t.Helper()
		got := contextsByName(t, m)
		if c, ok := got[name]; len(got) != 1 || !ok || c.Replaces != replaces || c.Added != (replaces != "") {
			t.Errorf("contexts = %+v, want only %s replacing %q", got, name, replaces)
		}
	}
	rename := func(from, to string) {
		t.Helper()
		if err := m.RenameContext(from, to); err != nil {
			t.Fatal(err)
		}
	}

	if err := m.SetCredentialMapping(kubeadmContext, "aws-vault", "work"); err != nil {
		t.Fatal(err)
	}
	rename(kubeadmContext, "prod")
	only("prod", kubeadmContext)
	ping("prod", "v1.31.0")
	if kc, _ := m.Kubeconfig(); kc.CurrentContext != "prod" {
		t.Errorf("current context = %q", kc.CurrentContext)
	}
	if got := contextsByName(t, m)["prod"]; got.Namespace != "shop" || got.Cluster != "kubernetes" || got.User != "kubernetes-admin" {
		t.Errorf("details changed: %+v", got)
	}
	if data, _ := os.ReadFile(addedFiles(t, m)[0]); strings.Contains(string(data), "token") {
		t.Error("a rename copied the credentials")
	}
	// The hidden original must not count as another copy of the cluster.
	same := KubeconfigSource{Content: ownText}
	if in, err := m.InspectKubeconfig(same, "prod"); err != nil || in.Contexts[0].Problem != "" {
		t.Errorf("inspect = %+v, %v", in, err)
	}
	// A new manager is a restart.
	m = readyManager()
	only("prod", kubeadmContext)

	rename("prod", kubeadmContext)
	only(kubeadmContext, "")
	if files := addedFiles(t, m); len(files) != 0 {
		t.Errorf("left %v", files)
	}

	bad := KubeconfigSource{Content: kubeadmConfig(two.URL, embeddedCA(two), "bad")}
	if err := m.ReplaceKubeconfig(context.Background(), kubeadmContext, bad, kubeadmContext); err == nil {
		t.Error("accepted bad credentials")
	}
	only(kubeadmContext, "")
	good := KubeconfigSource{Content: kubeadmConfig(two.URL, embeddedCA(two), "good")}
	if err := m.ReplaceKubeconfig(context.Background(), kubeadmContext, good, kubeadmContext); err != nil {
		t.Fatal(err)
	}
	only(kubeadmContext, kubeadmContext)
	ping(kubeadmContext, "v1.32.0")
	rename(kubeadmContext, "prod")
	only("prod", kubeadmContext)
	ping("prod", "v1.32.0")
	rename("prod", kubeadmContext)
	ping(kubeadmContext, "v1.32.0")
	rename(kubeadmContext, "prod")

	if err := m.RemoveCluster("prod"); err != nil {
		t.Fatal(err)
	}
	only(kubeadmContext, "")
	ping(kubeadmContext, "v1.31.0")
	if mapping, ok := m.creds.mapping(kubeadmContext); !ok || mapping.Profile != "work" || m.creds.hasMapping("prod") {
		t.Error("the credential mapping did not come back")
	}
	if data, _ := os.ReadFile(own); string(data) != ownText {
		t.Error("the user's kubeconfig changed")
	}
}
