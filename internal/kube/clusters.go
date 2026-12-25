package kube

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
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

	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Clusters added in Klustr are kept as one kubeconfig file each, holding a
// single context, in a directory Klustr owns; the user's own kubeconfig is
// never written to. They join the end of the loading precedence, so the user's
// file wins a name clash, except for a stand-in (see replacesExtension).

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

// addedClusterFiles lists the added kubeconfigs, those standing in for one of
// the user's own contexts apart. A file that does not parse is left out: one
// broken entry in the precedence makes every context unloadable.
func addedClusterFiles(dir string) (standIns, added []string) {
	if dir == "" {
		return nil, nil
	}
	paths, err := filepath.Glob(filepath.Join(dir, "*"+addedClusterExt))
	if err != nil {
		return nil, nil
	}
	for _, path := range paths {
		cfg, err := clientcmd.LoadFromFile(path)
		if err != nil {
			continue
		}
		standIn := false
		for _, kctx := range cfg.Contexts {
			standIn = standIn || replacedContext(kctx) != ""
		}
		if standIn {
			standIns = append(standIns, path)
		} else {
			added = append(added, path)
		}
	}
	return standIns, added
}

// replacesExtension marks a stored context that stands in for one of the user's
// own kubeconfig, by that context's name. Renaming or replacing such a context
// writes a stand-in, since the user's file is never edited.
const replacesExtension = "klustr.dev/replaces"

func replacedContext(kctx *clientcmdapi.Context) string {
	ext, ok := kctx.Extensions[replacesExtension].(*k8sruntime.Unknown)
	if !ok {
		return ""
	}
	var name string
	if err := json.Unmarshal(ext.Raw, &name); err != nil {
		return ""
	}
	return name
}

func setReplacedContext(kctx *clientcmdapi.Context, name string) error {
	delete(kctx.Extensions, replacesExtension)
	if name == "" {
		return nil
	}
	raw, err := json.Marshal(name)
	if err != nil {
		return err
	}
	if kctx.Extensions == nil {
		kctx.Extensions = map[string]k8sruntime.Object{}
	}
	kctx.Extensions[replacesExtension] = &k8sruntime.Unknown{Raw: raw, ContentType: k8sruntime.ContentTypeJSON}
	return nil
}

// loadVisibleConfig loads the merged kubeconfig without the user's contexts
// that a renamed stand-in replaces.
func loadVisibleConfig(rules *clientcmd.ClientConfigLoadingRules, addedDir string) (*clientcmdapi.Config, error) {
	cfg, err := rules.Load()
	if err != nil {
		return nil, err
	}
	hidden := map[string]string{}
	for name, kctx := range cfg.Contexts {
		if addedClusterID(addedDir, kctx.LocationOfOrigin) == "" {
			continue
		}
		original := cfg.Contexts[replacedContext(kctx)]
		if original != nil && addedClusterID(addedDir, original.LocationOfOrigin) == "" {
			hidden[replacedContext(kctx)] = name
		}
	}
	for original, name := range hidden {
		delete(cfg.Contexts, original)
		if cfg.CurrentContext == original {
			cfg.CurrentContext = name
		}
	}
	return cfg, nil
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
	delete(kctx.Extensions, replacesExtension)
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
// cluster or running any credential command. replacing names the cluster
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
	visible, err := loadVisibleConfig(m.loadingRules(), m.clustersDir)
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
		} else if dup := findDuplicate(visible, extracted, replacing); dup != "" {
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
	path, err := m.newClusterPath()
	if err != nil {
		return nil, err
	}
	if err := writeAddedKubeconfig(path, addedKubeconfig(cfg, addedClusterID(m.clustersDir, path), newName)); err != nil {
		return nil, err
	}
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return &AddedCluster{ContextName: newName, Version: result.Version}, nil
}

// ReplaceKubeconfig swaps the kubeconfig behind a cluster for one context of
// src, under the same rules as AddCluster. The entry keeps its name, so nothing
// remembered about it is lost. Sessions are stopped; the caller reconnects.
func (m *ClientManager) ReplaceKubeconfig(ctx context.Context, contextName string, src KubeconfigSource, srcContext string) error {
	m.waitEnvReady(ctx)
	if _, _, err := m.storedCluster(contextName); err != nil {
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
	path, stored, err := m.storedCluster(contextName)
	if err != nil {
		return err
	}
	if err := m.assertNotDuplicate(cfg, contextName); err != nil {
		return err
	}
	next := addedKubeconfig(cfg, addedClusterID(m.clustersDir, path), contextName)
	if err := setReplacedContext(next.Contexts[contextName], replacedContext(stored.Contexts[contextName])); err != nil {
		return err
	}
	if err := writeAddedKubeconfig(path, next); err != nil {
		return err
	}
	m.StopWatch(contextName)
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return nil
}

func (m *ClientManager) assertNotDuplicate(cfg *clientcmdapi.Config, except string) error {
	existing, err := loadVisibleConfig(m.loadingRules(), m.clustersDir)
	if err != nil {
		return err
	}
	if name := findDuplicate(existing, cfg, except); name != "" {
		return errDuplicateCluster(name)
	}
	return nil
}

// refuseDuplicateClusters is off for now, so one cluster can be added more than
// once under different context names. Names stay unique either way.
var refuseDuplicateClusters = false

func errDuplicateCluster(name string) error {
	return fmt.Errorf("this cluster is already in Infrastructure as %q", name)
}

// findDuplicate returns the context in existing that reaches the same server
// and namespace with the same credentials as cfg's current one. The same
// server with other credentials is a different entry.
func findDuplicate(existing, cfg *clientcmdapi.Config, except string) string {
	if !refuseDuplicateClusters {
		return ""
	}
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

func (m *ClientManager) newClusterPath() (string, error) {
	if m.clustersDir == "" {
		return "", errors.New("no user configuration directory to store the cluster in")
	}
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return filepath.Join(m.clustersDir, hex.EncodeToString(raw)+addedClusterExt), nil
}

// storedCluster returns the file Klustr keeps a context in and its contents.
// For a context of the user's own kubeconfig that is a stand-in not written
// yet. It holds only the context entry: the cluster and user it names still
// come from the user's file, so credentials rotated there keep working.
func (m *ClientManager) storedCluster(contextName string) (string, *clientcmdapi.Config, error) {
	existing, err := loadVisibleConfig(m.loadingRules(), m.clustersDir)
	if err != nil {
		return "", nil, err
	}
	kctx := existing.Contexts[contextName]
	if kctx == nil {
		return "", nil, fmt.Errorf("context %q not found", contextName)
	}
	if addedClusterID(m.clustersDir, kctx.LocationOfOrigin) != "" {
		cfg, err := clientcmd.LoadFromFile(kctx.LocationOfOrigin)
		return kctx.LocationOfOrigin, cfg, err
	}
	path, err := m.newClusterPath()
	if err != nil {
		return "", nil, err
	}
	standIn := kctx.DeepCopy()
	if err := setReplacedContext(standIn, contextName); err != nil {
		return "", nil, err
	}
	cfg := clientcmdapi.NewConfig()
	cfg.Contexts[contextName] = standIn
	return path, cfg, nil
}

// RenameContext renames a context within Klustr. Sessions on the old name are
// stopped, since every client and watcher is keyed by it.
func (m *ClientManager) RenameContext(contextName, newName string) error {
	if contextName == newName {
		return nil
	}
	if err := validateContextName(newName); err != nil {
		return err
	}
	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	path, cfg, err := m.storedCluster(contextName)
	if err != nil {
		return err
	}
	existing, err := m.loadingRules().Load()
	if err != nil {
		return err
	}
	restoring := newName == replacedContext(cfg.Contexts[contextName])
	if taken := existing.Contexts[newName]; taken != nil {
		// Only the user's own context that this one stands in for may be there.
		if !restoring || addedClusterID(m.clustersDir, taken.LocationOfOrigin) != "" {
			return errContextNameTaken(newName)
		}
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
	if restoring && len(cfg.Clusters) == 0 {
		// Back to the original name with nothing else changed: no stand-in needed.
		err = os.Remove(path)
	} else {
		err = writeAddedKubeconfig(path, cfg)
	}
	if err != nil {
		return err
	}
	if mapped {
		_ = m.creds.clearMapping(contextName)
	}
	// The guard moves before the frontend knows the new name, so a connected
	// read-only cluster is never writable in between.
	m.mu.Lock()
	if m.readOnly[contextName] {
		m.readOnly[newName] = true
		delete(m.readOnly, contextName)
	}
	m.mu.Unlock()
	m.StopWatch(contextName)
	m.refreshLoadingRules()
	m.emitContextsChanged()
	return nil
}

// RemoveCluster forgets a cluster added in Klustr. The cluster itself and the
// kubeconfig it was added from are untouched. Removing a stand-in brings the
// user's own context back, with its credential mapping.
func (m *ClientManager) RemoveCluster(contextName string) error {
	m.clustersMu.Lock()
	defer m.clustersMu.Unlock()
	existing, err := loadVisibleConfig(m.loadingRules(), m.clustersDir)
	if err != nil {
		return err
	}
	kctx := existing.Contexts[contextName]
	if kctx == nil {
		return fmt.Errorf("context %q not found", contextName)
	}
	path := kctx.LocationOfOrigin
	if addedClusterID(m.clustersDir, path) == "" {
		return fmt.Errorf("context %q comes from your own kubeconfig, which Infrastructure does not change", contextName)
	}
	original := replacedContext(kctx)
	if mapping, ok := m.creds.mapping(contextName); ok && original != contextName {
		if original != "" {
			if err := m.creds.setMapping(original, mapping); err != nil {
				return err
			}
		}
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
