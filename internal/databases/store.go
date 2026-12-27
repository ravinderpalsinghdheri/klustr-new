package databases

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/zalando/go-keyring"
)

const (
	Postgres   = "postgresql"
	MySQL      = "mysql"
	MariaDB    = "mariadb"
	ClickHouse = "clickhouse"
	Redis      = "redis"
	MongoDB    = "mongodb"

	RouteDirect     = "direct"
	RouteSSH        = "ssh"
	RouteKubernetes = "kubernetes"

	HostNone       = "none"
	HostServer     = "server"
	HostLocal      = "local"
	HostPrometheus = "prometheus"

	TLSOff     = "off"
	TLSRequire = "require"
	TLSVerify  = "verify"

	BackupNone       = "none"
	BackupFolder     = "folder"
	BackupPgBackRest = "pgbackrest"

	minInterval     = 5
	defaultInterval = 15
	maxNameLen      = 128
	maxTimeout      = 60
)

var defaultPorts = map[string]int{Postgres: 5432, MySQL: 3306, MariaDB: 3306, ClickHouse: 8123, Redis: 6379, MongoDB: 27017}

// Instance is one saved database server. It never holds a secret.
type Instance struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Engine string `json:"engine"`
	Host   string `json:"host"`
	Port   int    `json:"port"`
	// URI is a MongoDB connection string without its account. Host and Port then
	// follow from it, and Port is 0 when DNS tells the ports.
	URI string `json:"uri"`
	// TimeoutSeconds is how long to wait for a connection, 0 for the default.
	TimeoutSeconds int      `json:"timeoutSeconds"`
	User           string   `json:"user"`
	Database       string   `json:"database"`
	TLS            string   `json:"tls"`
	Environment    string   `json:"environment"`
	Tags           []string `json:"tags"`
	// Cluster is the name the user gave the cluster this belongs to. Without
	// one, members that replicate from each other are still shown together.
	Cluster string `json:"cluster"`

	// Route is how the database is reached: directly, through the SSH server
	// ServerID, or through a Kubernetes Service.
	Route         string `json:"route"`
	ServerID      string `json:"serverId"`
	KubeContext   string `json:"kubeContext"`
	KubeNamespace string `json:"kubeNamespace"`
	KubeService   string `json:"kubeService"`

	// HostSource is where CPU, memory and disk figures come from.
	HostSource    string `json:"hostSource"`
	PrometheusURL string `json:"prometheusUrl"`
	// PrometheusInstance is the instance label of the machine's node_exporter.
	PrometheusInstance string `json:"prometheusInstance"`

	IntervalSeconds int    `json:"intervalSeconds"`
	Paused          bool   `json:"paused"`
	LogPath         string `json:"logPath"`

	BackupSource string `json:"backupSource"`
	BackupPath   string `json:"backupPath"`
	// BackupMaxAgeHours is the age from which the last backup is overdue.
	BackupMaxAgeHours int `json:"backupMaxAgeHours"`
}

type fileData struct {
	Instances []Instance `json:"instances"`
	Rules     []Rule     `json:"rules,omitempty"`
	// Mutes holds until when a rule stays silent for an instance.
	Mutes map[string]time.Time `json:"mutes,omitempty"`
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func loadFile(path string) (fileData, error) {
	var data fileData
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			err = nil
		}
		return data, err
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return fileData{}, fmt.Errorf("the saved database list %s is not readable: %w", path, err)
	}
	return data, nil
}

func saveFile(path string, data fileData) error {
	raw, err := json.MarshalIndent(data, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".databases-*")
	if err != nil {
		return err
	}
	_, err = f.Write(raw)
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

func oneOf(value *string, allowed ...string) bool {
	if *value == "" {
		*value = allowed[0]
	}
	return slices.Contains(allowed, *value)
}

func normalize(in Instance) (Instance, error) {
	for _, field := range []*string{
		&in.Name, &in.Host, &in.User, &in.Database, &in.Environment, &in.Cluster, &in.KubeContext, &in.KubeNamespace,
		&in.KubeService, &in.PrometheusURL, &in.PrometheusInstance, &in.LogPath, &in.BackupPath,
	} {
		*field = strings.TrimSpace(*field)
		if len(*field) > 1024 || strings.ContainsFunc(*field, unicode.IsControl) {
			return in, errors.New("a field is too long or holds a control character")
		}
	}
	if strings.HasPrefix(in.Host, "[") && strings.HasSuffix(in.Host, "]") {
		in.Host = in.Host[1 : len(in.Host)-1]
	}
	tags := []string{}
	for _, tag := range in.Tags {
		if tag = strings.TrimSpace(tag); tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	in.Tags = tags
	if defaultPorts[in.Engine] == 0 {
		return in, errors.New("choose a database engine")
	}
	in, err := normalizeURI(in)
	if err != nil {
		return in, err
	}
	srv := in.URI != "" && in.Port == 0
	if in.Port == 0 && !srv {
		in.Port = defaultPorts[in.Engine]
	}
	if in.IntervalSeconds == 0 {
		in.IntervalSeconds = defaultInterval
	}
	if in.BackupMaxAgeHours == 0 {
		in.BackupMaxAgeHours = 26
	}
	if !oneOf(&in.Route, RouteDirect, RouteSSH, RouteKubernetes) || !oneOf(&in.HostSource, HostNone, HostServer, HostLocal, HostPrometheus) ||
		!oneOf(&in.TLS, TLSOff, TLSRequire, TLSVerify) || !oneOf(&in.BackupSource, BackupNone, BackupFolder, BackupPgBackRest) {
		return in, errors.New("unknown option")
	}
	if in.Route == RouteKubernetes {
		if in.KubeContext == "" || in.KubeNamespace == "" || in.KubeService == "" {
			return in, errors.New("enter the context, namespace and Service of the database")
		}
		in.Host = in.KubeService + "." + in.KubeNamespace
	}
	if in.Name == "" {
		in.Name = in.Host
	}
	switch {
	case in.Host == "":
		return in, errors.New("enter a host name or IP address")
	case strings.ContainsAny(in.Host, " \t/@,?"):
		return in, fmt.Errorf("%q is not a host name or IP address", in.Host)
	case !srv && in.Port < 1 || in.Port > 65535:
		return in, fmt.Errorf("port %d is out of range", in.Port)
	case len(in.Name) > maxNameLen:
		return in, errors.New("the name is too long")
	case in.IntervalSeconds < minInterval || in.IntervalSeconds > 3600:
		return in, fmt.Errorf("the interval must be between %d and 3600 seconds", minInterval)
	case in.ServerID == "" && (in.Route == RouteSSH || in.HostSource == HostServer):
		return in, errors.New("choose the server to go through")
	case in.HostSource == HostPrometheus && (in.PrometheusURL == "" || in.PrometheusInstance == ""):
		return in, errors.New("enter the Prometheus address and the instance label")
	case in.BackupSource == BackupFolder && !strings.HasPrefix(in.BackupPath, "/"):
		return in, errors.New("enter the full path of the backup folder")
	case in.BackupSource != BackupNone && in.HostSource != HostServer && in.HostSource != HostLocal:
		return in, errors.New("checking backups needs the server's own figures: choose a server or this computer")
	case in.User == "" && (in.Engine == Postgres || in.Engine == MySQL || in.Engine == MariaDB):
		return in, errors.New("enter the user to sign in as")
	}
	return in, nil
}

const (
	keyringService = "klustr-database"
	// The keyring may ask the user to unlock it.
	keyringWait = 30 * time.Second

	SecretKeyring = "keyring"
	SecretMemory  = "memory"
	SecretNone    = "none"
)

// secrets keeps passwords in the system keyring, and in memory for this run.
// What the keyring refuses is never written elsewhere.
type secrets struct {
	memory map[string]string
	where  map[string]string
}

func withWait[T any](f func() (T, error)) (T, error) {
	type answer struct {
		value T
		err   error
	}
	ch := make(chan answer, 1)
	go func() {
		v, err := f()
		ch <- answer{v, err}
	}()
	select {
	case a := <-ch:
		return a.value, a.err
	case <-time.After(keyringWait):
		var zero T
		return zero, errors.New("the keyring does not answer")
	}
}

func keyringSet(id, secret string) error {
	_, err := withWait(func() (struct{}, error) { return struct{}{}, keyring.Set(keyringService, id, secret) })
	return err
}

func keyringGet(id string) (string, error) {
	return withWait(func() (string, error) { return keyring.Get(keyringService, id) })
}

func keyringDelete(id string) {
	_, _ = withWait(func() (struct{}, error) { return struct{}{}, keyring.Delete(keyringService, id) })
}
