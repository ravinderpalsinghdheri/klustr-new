package servers

import (
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
)

const (
	KeyTypeEd25519 = "ed25519"
	KeyTypeRSA     = "rsa"

	rsaBits = 4096
	// The least ssh-keygen takes.
	minPassphrase = 5
)

// KeyDestination is where a new key of some name would go.
type KeyDestination struct {
	Path string `json:"path"`
	// Problem says why no key can be made there, such as a file in the way.
	Problem string `json:"problem"`
}

// Files ssh itself reads from ~/.ssh.
var sshFiles = []string{"config", "known_hosts", "known_hosts.old", "known_hosts2", "authorized_keys", "authorized_keys2", "environment", "rc"}

// keyFileName turns a name such as Production-Key into production_key.
func keyFileName(name string) string {
	safe := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' {
			return r
		}
		return '_'
	}, strings.ToLower(strings.TrimSpace(name)))
	return strings.Trim(safe, "._")
}

// NewKeyDestination tells where GenerateKey would put a key called name.
func (m *Manager) NewKeyDestination(name string) KeyDestination {
	path, err := m.newKeyPath(name)
	d := KeyDestination{Path: path}
	if err != nil {
		d.Problem = err.Error()
	}
	return d
}

func (m *Manager) newKeyPath(name string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	file := keyFileName(name)
	if file == "" {
		return "", errors.New("enter a name with letters or digits")
	}
	path := filepath.Join(home, ".ssh", file)
	m.mu.Lock()
	_, err = keyName(m.data.Keys, name, "")
	m.mu.Unlock()
	if err != nil {
		return path, err
	}
	if slices.Contains(sshFiles, file) || strings.HasSuffix(file, ".pub") {
		return path, fmt.Errorf("%s is not a name for a key file; choose another name", file)
	}
	for _, p := range []string{path, path + ".pub"} {
		if _, err := os.Lstat(p); err == nil {
			return path, fmt.Errorf("%s already exists; choose another name", p)
		} else if !errors.Is(err, os.ErrNotExist) {
			return path, err
		}
	}
	return path, nil
}

// GenerateKey makes a key pair in ~/.ssh and lists it. It never replaces a
// file: a key that is overwritten is gone for every server that knows it. The
// passphrase goes into no command line and is not kept.
func (m *Manager) GenerateKey(name, keyType, passphrase string) (LocalKey, error) {
	name = strings.TrimSpace(name)
	path, err := m.newKeyPath(name)
	if err != nil {
		return LocalKey{}, err
	}
	if passphrase != "" && len(passphrase) < minPassphrase {
		return LocalKey{}, fmt.Errorf("a passphrase needs at least %d characters", minPassphrase)
	}
	var private crypto.Signer
	switch keyType {
	case KeyTypeEd25519:
		_, private, err = ed25519.GenerateKey(rand.Reader)
	case KeyTypeRSA:
		private, err = rsa.GenerateKey(rand.Reader, rsaBits)
	default:
		err = fmt.Errorf("unknown key type %q", keyType)
	}
	if err != nil {
		return LocalKey{}, err
	}
	public, err := ssh.NewPublicKey(private.Public())
	if err != nil {
		return LocalKey{}, err
	}
	var block *pem.Block
	if passphrase == "" {
		block, err = ssh.MarshalPrivateKey(private, name)
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(private, name, []byte(passphrase))
	}
	if err != nil {
		return LocalKey{}, err
	}
	raw := pem.EncodeToMemory(block)
	defer clear(raw)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return LocalKey{}, err
	}
	if err := writeNewFile(path, raw, 0o600); err != nil {
		return LocalKey{}, err
	}
	if err := writeNewFile(path+".pub", []byte(publicLine(public, name)+"\n"), 0o644); err != nil {
		_ = os.Remove(path)
		return LocalKey{}, err
	}
	saved := savedKey{Name: name, Path: path, PublicKey: publicLine(public, name), Encrypted: passphrase != ""}
	if err := m.listKey(saved, ActivityCreated); err != nil {
		return LocalKey{}, fmt.Errorf("the key was made in %s, but not added to the list: %w", path, err)
	}
	return m.localKey(saved.id())
}

// writeNewFile fails when there is anything at path, and leaves nothing behind
// when it cannot finish.
func writeNewFile(path string, content []byte, perm os.FileMode) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%s already exists; choose another name", path)
	}
	if err != nil {
		return err
	}
	_, err = f.Write(content)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}
