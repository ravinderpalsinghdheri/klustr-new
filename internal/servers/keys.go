package servers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

// LocalKey is an SSH key on this computer. Only its public half is read.
type LocalKey struct {
	// Path is the private key file, empty for a key only the agent holds.
	Path        string `json:"path"`
	Type        string `json:"type"`
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment"`
	PublicKey   string `json:"publicKey"`
	InAgent     bool   `json:"inAgent"`
	// Name is what the user called the key; only an added key has one.
	Name  string `json:"name"`
	Added bool   `json:"added"`
	// Missing is set when the file of an added key is gone.
	Missing bool `json:"missing"`
	// Encrypted is known for added keys only: the others are not opened.
	Encrypted bool `json:"encrypted"`
}

// LocalKeys lists the key pairs in ~/.ssh, the keys the user added and the keys
// in the SSH agent.
func (m *Manager) LocalKeys() []LocalKey {
	keys := []LocalKey{}
	if home, err := os.UserHomeDir(); err == nil {
		keys = keysIn(filepath.Join(home, ".ssh"))
	}
	keys = m.mergeAddedKeys(keys)
	sock, err := dialAgent()
	if err != nil {
		return keys
	}
	defer sock.Close()
	held, err := agent.NewClient(sock).List()
	if err != nil {
		return keys
	}
	for _, k := range held {
		fingerprint := ssh.FingerprintSHA256(k)
		if i := slices.IndexFunc(keys, func(o LocalKey) bool { return o.Fingerprint == fingerprint }); i >= 0 {
			keys[i].InAgent = true
			continue
		}
		keys = append(keys, LocalKey{Type: k.Format, Fingerprint: fingerprint, Comment: k.Comment, PublicKey: k.String(), InAgent: true})
	}
	return keys
}

func (m *Manager) mergeAddedKeys(keys []LocalKey) []LocalKey {
	m.mu.Lock()
	saved := slices.Clone(m.data.Keys)
	m.mu.Unlock()
	for _, k := range saved {
		public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(k.PublicKey))
		if err != nil {
			continue
		}
		_, statErr := os.Stat(k.Path)
		fingerprint := ssh.FingerprintSHA256(public)
		i := slices.IndexFunc(keys, func(o LocalKey) bool { return o.Fingerprint == fingerprint })
		if i < 0 {
			i = len(keys)
			keys = append(keys, LocalKey{Type: public.Type(), Fingerprint: fingerprint, PublicKey: k.PublicKey})
		}
		keys[i].Name, keys[i].Path, keys[i].Added, keys[i].Missing = k.Name, k.Path, true, statErr != nil
		keys[i].Encrypted, keys[i].PublicKey = k.Encrypted, k.PublicKey
	}
	return keys
}

// AddKey lists a private key file from anywhere on this computer. The file is
// neither copied nor changed, and passphrase is only used to read it here.
func (m *Manager) AddKey(name, path, passphrase string) error {
	path = expandHome(strings.TrimSpace(path))
	if path == "" {
		return errors.New("choose a private key file")
	}
	if !filepath.IsAbs(path) {
		return errors.New("enter the full path of the private key file")
	}
	path = filepath.Clean(path)
	if strings.TrimSpace(name) == "" {
		name = filepath.Base(path)
	}
	public, encrypted, err := publicKeyOf(path, passphrase)
	if err != nil {
		return err
	}
	fingerprint := ssh.FingerprintSHA256(public)

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, k := range m.data.Keys {
		if savedFingerprint(k) == fingerprint {
			return fmt.Errorf("this key is already in the list as %q", k.Name)
		}
	}
	if name, err = keyName(m.data.Keys, name, ""); err != nil {
		return err
	}
	next := m.data
	next.Keys = append(slices.Clone(m.data.Keys), savedKey{
		Name: name, Path: path, PublicKey: publicLine(public, name), Encrypted: encrypted,
	})
	return m.saveLocked(next)
}

// RenameKey changes the name of an added key.
func (m *Manager) RenameKey(fingerprint, name string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.IndexFunc(m.data.Keys, func(k savedKey) bool { return savedFingerprint(k) == fingerprint })
	if i < 0 {
		return errKeyGone
	}
	name, err := keyName(m.data.Keys, name, fingerprint)
	if err != nil {
		return err
	}
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(m.data.Keys[i].PublicKey))
	if err != nil {
		return err
	}
	next := m.data
	next.Keys = slices.Clone(m.data.Keys)
	next.Keys[i].Name, next.Keys[i].PublicKey = name, publicLine(public, name)
	return m.saveLocked(next)
}

var errKeyGone = errors.New("this key is no longer in the list")

// keyName checks a name against every key but the one being renamed.
func keyName(keys []savedKey, name, renamed string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", errors.New("enter a name")
	}
	if len(name) > maxNameLen || hasControl(name) {
		return "", errors.New("the name is too long or holds a control character")
	}
	for _, k := range keys {
		if strings.EqualFold(k.Name, name) && savedFingerprint(k) != renamed {
			return "", fmt.Errorf("a key named %q is already in the list", k.Name)
		}
	}
	return name, nil
}

func publicLine(public ssh.PublicKey, comment string) string {
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(public))) + " " + comment
}

// RemoveKey takes an added key off the list. Its file stays.
func (m *Manager) RemoveKey(fingerprint string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.data
	next.Keys = slices.DeleteFunc(slices.Clone(m.data.Keys), func(k savedKey) bool { return savedFingerprint(k) == fingerprint })
	if len(next.Keys) == len(m.data.Keys) {
		return errKeyGone
	}
	return m.saveLocked(next)
}

func savedFingerprint(k savedKey) string {
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(k.PublicKey))
	if err != nil {
		return ""
	}
	return ssh.FingerprintSHA256(public)
}

// publicKeyOf reads the public half of a private key file, and whether a
// passphrase protects the file. Its errors never quote the file.
func publicKeyOf(path, passphrase string) (public ssh.PublicKey, encrypted bool, err error) {
	const maxKeyFile = 1 << 20
	info, err := os.Stat(path)
	if err != nil {
		return nil, false, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxKeyFile {
		return nil, false, errors.New("this is not a private key file")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, false, err
	}
	defer clear(raw)
	if bytes.HasPrefix(raw, []byte("PuTTY-User-Key-File")) {
		return nil, false, errors.New("PuTTY .ppk keys are not supported; choose a key in OpenSSH or PEM format")
	}
	if bytes.Contains(raw, []byte("-----BEGIN ENCRYPTED PRIVATE KEY-----")) {
		return nil, false, errors.New("this encrypted PKCS#8 key is not supported; convert a copy of it with: ssh-keygen -p -f <copy>")
	}
	if _, _, _, _, err := ssh.ParseAuthorizedKey(raw); err == nil {
		return nil, false, errors.New("this is the public key; choose the private key file, usually the one without .pub")
	}
	signer, err := ssh.ParsePrivateKey(raw)
	var locked *ssh.PassphraseMissingError
	if errors.As(err, &locked) {
		if passphrase == "" {
			// An OpenSSH key carries its public half in the clear.
			if locked.PublicKey != nil {
				return locked.PublicKey, true, nil
			}
			return nil, true, errors.New("enter the passphrase: this key format hides its public half without it")
		}
		if signer, err = ssh.ParsePrivateKeyWithPassphrase(raw, []byte(passphrase)); err != nil {
			return nil, true, errors.New("the passphrase does not open the private key")
		}
		return signer.PublicKey(), true, nil
	}
	if err != nil {
		return nil, false, errors.New("this is not a private key in OpenSSH or PEM format")
	}
	return signer.PublicKey(), false, nil
}

func keysIn(dir string) []LocalKey {
	keys := []LocalKey{}
	paths, _ := filepath.Glob(filepath.Join(dir, "*.pub"))
	for _, path := range paths {
		private := strings.TrimSuffix(path, ".pub")
		if _, err := os.Stat(private); err != nil {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		key, comment, _, _, err := ssh.ParseAuthorizedKey(raw)
		if err != nil {
			continue
		}
		line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)) + " ")
		if comment != "" {
			line += " " + comment
		}
		keys = append(keys, LocalKey{
			Path: private, Type: key.Type(), Fingerprint: ssh.FingerprintSHA256(key), Comment: comment, PublicKey: line,
		})
	}
	return keys
}

// InstallKey lets a local key sign in to a server, as ssh-copy-id does.
func (m *Manager) InstallKey(ctx context.Context, id, fingerprint string) error {
	s, err := m.writable(id)
	if err != nil {
		return err
	}
	keys := m.LocalKeys()
	i := slices.IndexFunc(keys, func(k LocalKey) bool { return k.Fingerprint == fingerprint })
	if i < 0 {
		return errors.New("this key is no longer on this computer")
	}
	ctx, cancel := context.WithTimeout(ctx, servicesWait)
	defer cancel()
	res, err := m.run(ctx, s, scripts{linux: installKeyScript(keys[i].PublicKey)}.build)
	if err != nil {
		return err
	}
	return commandProblem(res)
}

func installKeyScript(publicKey string) string {
	// type and key, without the comment, identify the entry.
	f := strings.Fields(publicKey)
	return `umask 077
k=` + shellQuote(publicKey) + `
f="$HOME/.ssh/authorized_keys"
mkdir -p "$HOME/.ssh" && touch "$f" || exit 1
grep -qF ` + shellQuote(strings.Join(f[:min(2, len(f))], " ")) + ` "$f" && exit 0
[ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ] && echo >> "$f"
printf '%s\n' "$k" >> "$f"`
}
