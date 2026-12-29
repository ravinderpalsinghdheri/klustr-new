package servers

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
	"unicode"
)

const (
	AuthKey      = "key"
	AuthAgent    = "agent"
	AuthPassword = "password"

	maxNameLen = 128
	// maxScriptSize keeps a script, base64-encoded, below the 128 KiB Linux
	// allows for a single argument.
	maxScriptSize = 64 << 10
)

// Server is one saved machine. It never holds a secret.
type Server struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Host string `json:"host"`
	Port int    `json:"port"`
	User string `json:"user"`
	Auth string `json:"auth"`
	// With AuthKey it is empty after the key was removed from Keys and Access:
	// then the user has to choose how to sign in.
	KeyPath string `json:"keyPath"`
	// CertPath is the SSH user certificate to sign in with, issued for the key
	// at KeyPath; "" for the key alone.
	CertPath string   `json:"certPath,omitempty"`
	Role     string   `json:"role"`
	Tags     []string `json:"tags"`
}

// Runbook is a saved script that can be run on any number of servers.
type Runbook struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Script      string `json:"script"`
	// Elevated runs the script as root, or not at all when sudo refuses.
	Elevated bool `json:"elevated"`
}

// savedKey points at a private key file, and with CertPath at a certificate
// for it. The files stay where they are: only the public half is stored.
type savedKey struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	PublicKey string `json:"publicKey"`
	Encrypted bool   `json:"encrypted"`
	CertPath  string `json:"certPath,omitempty"`
}

type fileData struct {
	Servers  []Server   `json:"servers"`
	Groups   []Group    `json:"groups"`
	Runbooks []Runbook  `json:"runbooks"`
	Keys     []savedKey `json:"keys,omitempty"`
	// RemovedKeys are the IDs of keys the user took off the list. Their files
	// may still be in ~/.ssh, from where they must not come back.
	RemovedKeys []string `json:"removedKeys"`
	// LastConnected holds when each server was last signed in to, by ID.
	LastConnected map[string]string `json:"lastConnected,omitempty"`
}

func defaultDir() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "klustr")
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func loadFile(path string) (fileData, error) {
	var data fileData
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return data, nil
	}
	if err != nil {
		return data, err
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return fileData{}, fmt.Errorf("the saved server list %s is not readable: %w", path, err)
	}
	if data.Groups == nil {
		data.Groups = legacyGroups(raw)
	}
	return data, nil
}

// writeFileAtomic replaces path in one step, so a crash never leaves half a
// file behind.
func writeFileAtomic(path string, content []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".servers-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, err = f.Write(content)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

func hasControl(s string) bool { return strings.ContainsFunc(s, unicode.IsControl) }

// ErrNoKey is what a server says that has no key to sign in with.
var ErrNoKey = errors.New("the SSH key of this server was removed; edit the server and choose how to sign in")

// NeedsSignIn reports whether the user has to choose how to sign in to s.
func (s Server) NeedsSignIn() bool { return s.Auth == AuthKey && s.KeyPath == "" }

func normalizeServer(s Server) (Server, error) {
	s.Name = strings.TrimSpace(s.Name)
	s.Host = strings.TrimSpace(s.Host)
	s.User = strings.TrimSpace(s.User)
	s.KeyPath = strings.TrimSpace(s.KeyPath)
	s.CertPath = strings.TrimSpace(s.CertPath)
	s.Role = strings.TrimSpace(s.Role)
	// A pasted [::1] is an address, not part of one.
	if strings.HasPrefix(s.Host, "[") && strings.HasSuffix(s.Host, "]") {
		s.Host = s.Host[1 : len(s.Host)-1]
	}
	if s.Name == "" {
		s.Name = s.Host
	}
	if s.Port == 0 {
		s.Port = 22
	}
	tags := []string{}
	for _, tag := range s.Tags {
		if tag = strings.TrimSpace(tag); tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	s.Tags = tags

	switch {
	case s.Host == "":
		return s, errors.New("enter a host name or IP address")
	case strings.ContainsAny(s.Host, " \t/@,*?!|") || hasControl(s.Host):
		return s, fmt.Errorf("%q is not a host name or IP address", s.Host)
	case s.User == "":
		return s, errors.New("enter the user to sign in as")
	case s.Port < 1 || s.Port > 65535:
		return s, fmt.Errorf("port %d is out of range", s.Port)
	case len(s.Name) > maxNameLen || hasControl(s.Name+s.User+s.Role+strings.Join(s.Tags, "")):
		return s, errors.New("a field is too long or holds a control character")
	}
	switch s.Auth {
	case AuthKey:
		if s.KeyPath == "" {
			return s, errors.New("choose a private key file")
		}
	case AuthAgent, AuthPassword:
		s.KeyPath, s.CertPath = "", ""
	default:
		return s, fmt.Errorf("unknown sign-in method %q", s.Auth)
	}
	return s, nil
}

func normalizeRunbook(r Runbook) (Runbook, error) {
	r.Name = strings.TrimSpace(r.Name)
	r.Description = strings.TrimSpace(r.Description)
	r.Script = strings.ReplaceAll(r.Script, "\r\n", "\n")
	switch {
	case r.Name == "":
		return r, errors.New("enter a name")
	case strings.TrimSpace(r.Script) == "":
		return r, errors.New("enter a script")
	case len(r.Script) > maxScriptSize:
		return r, errors.New("the script is larger than 64 KB")
	}
	return r, nil
}
