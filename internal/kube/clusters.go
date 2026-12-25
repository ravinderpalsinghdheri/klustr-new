package kube

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Clusters added in Klustr are kept as one kubeconfig file each, holding a
// single context, in a directory Klustr owns. The files join the end of the
// loading precedence, so the user's own kubeconfig is never written to and
// always wins a name clash.

const (
	// maxKubeconfigSize bounds a picked file, which may be anything at all.
	maxKubeconfigSize = 4 << 20
	maxContextNameLen = 253
	// execPingTimeout leaves room for a credential plugin that opens a browser
	// or asks for a second factor.
	execPingTimeout = 60 * time.Second

	addedClusterExt = ".yaml"
)

var secretFlag = regexp.MustCompile(`(?i)secret|token|password|passphrase|credential|key`)

// KubeconfigSource is a kubeconfig the user picked or pasted. Path wins when
// both are set; a picked file is read in Go, so its contents never cross the
// binding.
type KubeconfigSource struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// KubeconfigCandidate is one context of a kubeconfig that is about to be added.
type KubeconfigCandidate struct {
	Name    string `json:"name"`
	Cluster string `json:"cluster"`
	Server  string `json:"server"`
	User    string `json:"user"`
	// SuggestedName is Name, or a free variant when a context already uses it.
	SuggestedName string `json:"suggestedName"`
	// ExecCommand is the credential command connecting would run. The UI shows
	// it before the connection check, which is the first thing to run it.
	ExecCommand string `json:"execCommand"`
	Insecure    bool   `json:"insecure"`
	// Problem says why the context cannot be added; empty when it is valid.
	Problem string `json:"problem"`
}

type KubeconfigInspection struct {
	Contexts       []KubeconfigCandidate `json:"contexts"`
	CurrentContext string                `json:"currentContext"`
}

type AddedCluster struct {
	ContextName string `json:"contextName"`
	Version     string `json:"version"`
}

func addedClustersDir() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "klustr", "clusters")
}

// addedClusterFiles lists the added kubeconfigs. A file that does not parse is
// left out: one broken entry in the precedence makes every context unloadable.
func addedClusterFiles(dir string) []string {
	if dir == "" {
		return []string{}
	}
	paths, err := filepath.Glob(filepath.Join(dir, "*"+addedClusterExt))
	if err != nil {
		return []string{}
	}
	return slices.DeleteFunc(paths, func(path string) bool {
		_, err := clientcmd.LoadFromFile(path)
		return err != nil
	})
}

// addedClusterID returns the id of the added cluster stored at path, or "" for
// a file that is not one of Klustr's.
func addedClusterID(dir, path string) string {
	if dir == "" || path == "" || filepath.Dir(path) != filepath.Clean(dir) {
		return ""
	}
	return strings.TrimSuffix(filepath.Base(path), addedClusterExt)
}

// Kubeconfigs merge by name and the first file wins, so two files that both
// call their cluster "kubernetes" (every kubeadm one does) would share one
// server. Entries of an added cluster carry its id to stay apart.
func scopedEntryName(name, id string) string { return name + "@" + id }

func unscopedEntryName(name, id string) string { return strings.TrimSuffix(name, "@"+id) }

func readKubeconfigSource(src KubeconfigSource) (*clientcmdapi.Config, error) {
	data := []byte(src.Content)
	if src.Path != "" {
		info, err := os.Stat(src.Path)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, errors.New("not a file")
		}
		if info.Size() > maxKubeconfigSize {
			return nil, errors.New("file is too large to be a kubeconfig")
		}
		if data, err = os.ReadFile(src.Path); err != nil {
			return nil, err
		}
	}
	if strings.TrimSpace(string(data)) == "" {
		return nil, errors.New("kubeconfig is empty")
	}
	cfg, err := clientcmd.Load(data)
	if err != nil {
		return nil, fmt.Errorf("not a valid kubeconfig: %w", err)
	}
	if len(cfg.Contexts) == 0 {
		return nil, errors.New("kubeconfig has no contexts")
	}
	return cfg, nil
}

// extractContext returns a self-contained kubeconfig with only contextName:
// certificate files are embedded and other paths made absolute against the
// source file's folder, so the result works from Klustr's own directory.
func extractContext(cfg *clientcmdapi.Config, sourcePath, contextName string) (*clientcmdapi.Config, error) {
	out := cfg.DeepCopy()
	out.CurrentContext = contextName
	if err := clientcmdapi.MinifyConfig(out); err != nil {
		return nil, err
	}
	if sourcePath == "" {
		for _, ref := range clientcmd.GetConfigFileReferences(out) {
			if *ref != "" && !filepath.IsAbs(*ref) {
				return nil, fmt.Errorf("it refers to the file %q by a relative path; select the kubeconfig file instead of pasting it", *ref)
			}
		}
	}
	for _, c := range out.Clusters {
		c.LocationOfOrigin = sourcePath
	}
	for _, a := range out.AuthInfos {
		a.LocationOfOrigin = sourcePath
	}
	if err := clientcmd.ResolveLocalPaths(out); err != nil {
		return nil, err
	}
	if err := clientcmd.ConfirmUsable(*out, contextName); err != nil {
		return nil, err
	}
	server := out.Clusters[out.Contexts[contextName].Cluster].Server
	if u, err := url.Parse(server); err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, fmt.Errorf("server %q is not an http(s) URL", server)
	}
	if err := clientcmdapi.FlattenConfig(out); err != nil {
		return nil, err
	}
	return out, nil
}

func loadContext(src KubeconfigSource, contextName string) (*clientcmdapi.Config, error) {
	cfg, err := readKubeconfigSource(src)
	if err != nil {
		return nil, err
	}
	return extractContext(cfg, src.Path, contextName)
}

// displayCommand renders a credential command with the values of flags that
// carry a secret (kubelogin takes --oidc-client-secret) masked.
func displayCommand(exec *clientcmdapi.ExecConfig) string {
	out := []string{exec.Command}
	maskNext := false
	for _, arg := range exec.Args {
		flag, _, hasValue := strings.Cut(arg, "=")
		isFlag := strings.HasPrefix(arg, "-")
		secret := isFlag && secretFlag.MatchString(flag)
		switch {
		case secret && hasValue:
			arg = flag + "=***"
		case maskNext && !isFlag:
			arg = "***"
		}
		maskNext = secret && !hasValue
		out = append(out, arg)
	}
	return strings.Join(out, " ")
}

// addedKubeconfig renames a single-context config's entries for storage.
func addedKubeconfig(cfg *clientcmdapi.Config, id, contextName string) *clientcmdapi.Config {
	src := cfg.Contexts[cfg.CurrentContext]
	kctx := src.DeepCopy()
	kctx.Cluster = scopedEntryName(src.Cluster, id)
	kctx.AuthInfo = scopedEntryName(src.AuthInfo, id)
	out := clientcmdapi.NewConfig()
	// No current-context: with no kubeconfig of their own, the user's kubectl
	// default would otherwise appear to be whatever was added first.
	out.Contexts[contextName] = kctx
	out.Clusters[kctx.Cluster] = cfg.Clusters[src.Cluster]
	out.AuthInfos[kctx.AuthInfo] = cfg.AuthInfos[src.AuthInfo]
	return out
}

func validateContextName(name string) error {
	switch {
	case name == "":
		return errors.New("context name is required")
	case name != strings.TrimSpace(name):
		return errors.New("context name cannot start or end with a space")
	case len(name) > maxContextNameLen:
		return errors.New("context name is too long")
	case strings.ContainsFunc(name, unicode.IsControl):
		return errors.New("context name cannot contain control characters")
	}
	return nil
}

func freeContextName(name string, taken map[string]*clientcmdapi.Context) string {
	candidate := name
	for i := 2; taken[candidate] != nil; i++ {
		candidate = name + "-" + strconv.Itoa(i)
	}
	return candidate
}

func errContextNameTaken(name string) error {
	return fmt.Errorf("a context named %q already exists", name)
}

// writeAddedKubeconfig replaces path in one step, so a crash cannot leave a
// half-written file. CreateTemp makes it owner-only.
func writeAddedKubeconfig(path string, cfg *clientcmdapi.Config) error {
	data, err := clientcmd.Write(*cfg)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".new-*")
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		_ = os.Remove(f.Name())
	}
	return err
}

// InspectKubeconfig parses and validates a kubeconfig without contacting any
// cluster or running any credential command. replacing names the added cluster
// the kubeconfig is meant for, or is empty for a new one.
func (m *ClientManager) InspectKubeconfig(src KubeconfigSource, replacing string) (*KubeconfigInspection, error) {
	cfg, err := readKubeconfigSource(src)
	if err != nil {
		return nil, err
	}
	existing, err := m.loadingRules().Load()
	if err != nil {
		return nil, err
	}
	out := &KubeconfigInspection{Contexts: []KubeconfigCandidate{}, CurrentContext: cfg.CurrentContext}
	for name, kctx := range cfg.Contexts {
		c := KubeconfigCandidate{
			Name:          name,
			Cluster:       kctx.Cluster,
			User:          kctx.AuthInfo,
			SuggestedName: freeContextName(name, existing.Contexts),
		}
		if cl := cfg.Clusters[kctx.Cluster]; cl != nil {
			c.Server = cl.Server
			c.Insecure = cl.InsecureSkipTLSVerify
		}
		if auth := cfg.AuthInfos[kctx.AuthInfo]; auth != nil && auth.Exec != nil {
			c.ExecCommand = displayCommand(auth.Exec)
		}
		if extracted, err := extractContext(cfg, src.Path, name); err != nil {
			c.Problem = err.Error()
		} else if dup := findDuplicate(existing, extracted, replacing); dup != "" {
			c.Problem = errDuplicateCluster(dup).Error()
		}
		out.Contexts = append(out.Contexts, c)
	}
	slices.SortFunc(out.Contexts, func(a, b KubeconfigCandidate) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}

// AddCluster stores one context of src under newName. The kubeconfig must be
// valid and its API server must answer with the given credentials first;
// nothing is written otherwise.
func (m *ClientManager) AddCluster(ctx context.Context, src KubeconfigSource, contextName, newName string) (*AddedCluster, error) {
	m.waitEnvReady(ctx)
	if m.clustersDir == "" {
		return nil, errors.New("no user configuration directory to store the cluster in")
	}
	if err := validateContextName(newName); err != nil {
		return nil, err
	}
	if err := m.assertContextNameFree(newName); err != nil {
		return nil, err
	}
	cfg, err := loadContext(src, contextName)
	if err != nil {
		return nil, err
	}
	result := checkKubeconfig(ctx, cfg)
	if err := result.err(); err != nil {
		return nil, err
	}

	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	// The check above can take a minute; the name may be gone by now.
	if err := m.assertContextNameFree(newName); err != nil {
		return nil, err
	}
	if err := m.assertNotDuplicate(cfg, ""); err != nil {
		return nil, err
	}
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	id := hex.EncodeToString(raw)
	if err := writeAddedKubeconfig(filepath.Join(m.clustersDir, id+addedClusterExt), addedKubeconfig(cfg, id, newName)); err != nil {
		return nil, err
	}
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return &AddedCluster{ContextName: newName, Version: result.Version}, nil
}

// ReplaceKubeconfig swaps the kubeconfig behind an added cluster for one context
// of src, under the same rules as AddCluster. The entry keeps its name, so
// nothing remembered about it is lost.
func (m *ClientManager) ReplaceKubeconfig(ctx context.Context, contextName string, src KubeconfigSource, srcContext string) error {
	m.waitEnvReady(ctx)
	if _, err := m.addedClusterPath(contextName); err != nil {
		return err
	}
	cfg, err := loadContext(src, srcContext)
	if err != nil {
		return err
	}
	if err := checkKubeconfig(ctx, cfg).err(); err != nil {
		return err
	}

	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	// Looked up again: the cluster may have been removed during the check.
	path, err := m.addedClusterPath(contextName)
	if err != nil {
		return err
	}
	if err := m.assertNotDuplicate(cfg, contextName); err != nil {
		return err
	}
	if err := writeAddedKubeconfig(path, addedKubeconfig(cfg, addedClusterID(m.clustersDir, path), contextName)); err != nil {
		return err
	}
	m.StopWatch(contextName)
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return nil
}

func (m *ClientManager) assertNotDuplicate(cfg *clientcmdapi.Config, except string) error {
	existing, err := m.loadingRules().Load()
	if err != nil {
		return err
	}
	if name := findDuplicate(existing, cfg, except); name != "" {
		return errDuplicateCluster(name)
	}
	return nil
}

func errDuplicateCluster(name string) error {
	return fmt.Errorf("this cluster is already in Klustr as %q", name)
}

// findDuplicate returns the context in existing that reaches the same server
// and namespace with the same credentials as cfg's current one. The same
// server with other credentials is a different entry.
func findDuplicate(existing, cfg *clientcmdapi.Config, except string) string {
	want, err := connectionIdentity(cfg, cfg.CurrentContext)
	if err != nil {
		return ""
	}
	for _, name := range slices.Sorted(maps.Keys(existing.Contexts)) {
		if name == except {
			continue
		}
		if got, err := connectionIdentity(existing, name); err == nil && got == want {
			return name
		}
	}
	return ""
}

func connectionIdentity(cfg *clientcmdapi.Config, contextName string) (string, error) {
	c := cfg.DeepCopy()
	c.CurrentContext = contextName
	if err := clientcmdapi.MinifyConfig(c); err != nil {
		return "", err
	}
	if err := clientcmdapi.FlattenConfig(c); err != nil {
		return "", err
	}
	kctx := c.Contexts[contextName]
	cluster, auth := c.Clusters[kctx.Cluster], c.AuthInfos[kctx.AuthInfo]
	if cluster == nil || auth == nil {
		return "", errors.New("incomplete context")
	}
	id := clientcmdapi.NewConfig()
	id.Contexts["c"] = &clientcmdapi.Context{Namespace: kctx.Namespace}
	id.Clusters["c"] = &clientcmdapi.Cluster{Server: strings.TrimRight(cluster.Server, "/")}
	id.AuthInfos["c"] = auth
	data, err := clientcmd.Write(*id)
	return string(data), err
}

func (m *ClientManager) assertContextNameFree(name string) error {
	existing, err := m.loadingRules().Load()
	if err != nil {
		return err
	}
	if existing.Contexts[name] != nil {
		return errContextNameTaken(name)
	}
	return nil
}

// addedClusterPath returns the file holding an added cluster's context. A
// context from the user's own kubeconfig is refused: Klustr does not edit it.
func (m *ClientManager) addedClusterPath(contextName string) (string, error) {
	existing, err := m.loadingRules().Load()
	if err != nil {
		return "", err
	}
	kctx := existing.Contexts[contextName]
	if kctx == nil {
		return "", fmt.Errorf("context %q not found", contextName)
	}
	if addedClusterID(m.clustersDir, kctx.LocationOfOrigin) == "" {
		return "", fmt.Errorf("context %q comes from your own kubeconfig, which Klustr does not change", contextName)
	}
	return kctx.LocationOfOrigin, nil
}

// RenameContext renames the context of a cluster added in Klustr. Sessions on
// the old name are stopped, since every client and watcher is keyed by it.
func (m *ClientManager) RenameContext(contextName, newName string) error {
	if contextName == newName {
		return nil
	}
	if err := validateContextName(newName); err != nil {
		return err
	}
	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	path, err := m.addedClusterPath(contextName)
	if err != nil {
		return err
	}
	if err := m.assertContextNameFree(newName); err != nil {
		return err
	}
	cfg, err := clientcmd.LoadFromFile(path)
	if err != nil {
		return err
	}
	cfg.Contexts[newName] = cfg.Contexts[contextName]
	delete(cfg.Contexts, contextName)
	// Everything that can fail runs before the file changes: the frontend moves
	// its own per-context settings only when the rename succeeds.
	mapping, mapped := m.creds.mapping(contextName)
	if mapped {
		if err := m.creds.setMapping(newName, mapping); err != nil {
			return err
		}
	}
	if err := writeAddedKubeconfig(path, cfg); err != nil {
		return err
	}
	if mapped {
		_ = m.creds.clearMapping(contextName)
	}
	m.StopWatch(contextName)
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return nil
}

// RemoveCluster forgets a cluster added in Klustr. The cluster itself and the
// kubeconfig it was added from are untouched.
func (m *ClientManager) RemoveCluster(contextName string) error {
	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	path, err := m.addedClusterPath(contextName)
	if err != nil {
		return err
	}
	if m.creds.hasMapping(contextName) {
		if err := m.creds.clearMapping(contextName); err != nil {
			return err
		}
	}
	if err := os.Remove(path); err != nil {
		return err
	}
	m.StopWatch(contextName)
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return nil
}
