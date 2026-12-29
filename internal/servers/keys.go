package servers

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/pem"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

// LocalKey is an SSH key on this computer. Only its public half is read.
type LocalKey struct {
	// ID tells the credentials apart: a key and a certificate for it are two.
	ID string `json:"id"`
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
	// Bits is the size of an RSA key, 0 for the other types.
	Bits int `json:"bits"`
	// Exposed is set when other users of this computer can read the file.
	Exposed bool `json:"exposed"`
	// Hardware is set for a FIDO2 key, whose file is of no use without the
	// device. Only the SSH agent can sign in with one.
	Hardware bool `json:"hardware"`
	// CertPath and Certificate are set for a certificate; the other fields then
	// describe the private key it goes with.
	CertPath    string           `json:"certPath"`
	Certificate *CertificateInfo `json:"certificate"`
	// ServerIDs are the servers that sign in with it.
	ServerIDs []string `json:"serverIds"`
	// copies are other files with the same key.
	copies []string
}

const maxKeyFile = 1 << 20

func certID(path string) string { return "cert:" + filepath.Clean(expandHome(path)) }

func (k savedKey) id() string {
	if k.CertPath != "" {
		return certID(k.CertPath)
	}
	return savedFingerprint(k)
}

// credentialPath is the file that says what s signs in with.
func (s Server) credentialPath() string {
	if s.CertPath != "" {
		return s.CertPath
	}
	return s.KeyPath
}

func samePath(a, b string) bool {
	return a == b || a != "" && b != "" && filepath.Clean(expandHome(a)) == filepath.Clean(expandHome(b))
}

// uses reports whether s signs in with the private key at path, together with
// the certificate at certPath or without one.
func (s Server) uses(path, certPath string) bool {
	return s.Auth == AuthKey && samePath(s.KeyPath, path) && samePath(s.CertPath, certPath)
}

func (m *Manager) savedFor(s Server) (savedKey, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.IndexFunc(m.data.Keys, func(k savedKey) bool { return s.uses(k.Path, k.CertPath) })
	if i < 0 {
		return savedKey{}, false
	}
	return m.data.Keys[i], true
}

// describe fills in what the public key and the file say about k.
func (k *LocalKey) describe(public ssh.PublicKey) {
	k.Type, k.Fingerprint = public.Type(), ssh.FingerprintSHA256(public)
	k.Hardware = strings.HasPrefix(k.Type, "sk-")
	if c, ok := public.(ssh.CryptoPublicKey); ok {
		if r, ok := c.CryptoPublicKey().(*rsa.PublicKey); ok {
			k.Bits = r.N.BitLen()
		}
	}
	if k.ID == "" {
		k.ID = k.Fingerprint
	}
	// Windows has no such permissions.
	if info, err := os.Stat(k.Path); err == nil && runtime.GOOS != "windows" {
		k.Exposed = info.Mode().Perm()&0o077 != 0
	}
}

// LocalKeys lists the key pairs in ~/.ssh, the keys the user added and the keys
// in the SSH agent.
func (m *Manager) LocalKeys() []LocalKey {
	keys := m.localKeys()
	list, _ := m.List()
	for i := range keys {
		keys[i].ServerIDs = []string{}
		for _, s := range list {
			if (RemovedKey{Paths: append([]string{keys[i].Path}, keys[i].copies...), CertPath: keys[i].CertPath}).Matches(s) && s.KeyPath != "" {
				keys[i].ServerIDs = append(keys[i].ServerIDs, s.ID)
			}
		}
	}
	return keys
}

// localKey finds one of LocalKeys.
func (m *Manager) localKey(id string) (LocalKey, error) {
	keys := m.LocalKeys()
	if i := slices.IndexFunc(keys, func(k LocalKey) bool { return k.ID == id }); i >= 0 {
		return keys[i], nil
	}
	return LocalKey{}, errKeyGone
}

func (m *Manager) localKeys() []LocalKey {
	keys := []LocalKey{}
	if home, err := os.UserHomeDir(); err == nil {
		keys = keysIn(filepath.Join(home, ".ssh"))
	}
	keys = m.mergeAddedKeys(keys)
	m.mu.Lock()
	removed := m.data.RemovedKeys
	m.mu.Unlock()
	keys = slices.DeleteFunc(keys, func(k LocalKey) bool { return !k.Added && slices.Contains(removed, k.ID) })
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
		listed := false
		for i := range keys {
			if keys[i].Fingerprint == fingerprint {
				keys[i].InAgent, listed = true, true
			}
		}
		public, err := ssh.ParsePublicKey(k.Blob)
		if listed || err != nil || slices.Contains(removed, fingerprint) {
			continue
		}
		key := LocalKey{Comment: k.Comment, PublicKey: k.String(), InAgent: true}
		key.describe(public)
		keys = append(keys, key)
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
		key := LocalKey{
			ID: k.id(), Name: k.Name, Path: k.Path, Added: true, Missing: statErr != nil,
			Encrypted: k.Encrypted, PublicKey: k.PublicKey, CertPath: k.CertPath,
		}
		key.describe(public)
		if k.CertPath != "" {
			key.Certificate = k.certificate(public)
		}
		if i := slices.IndexFunc(keys, func(o LocalKey) bool { return o.ID == key.ID }); i >= 0 {
			key.Comment, key.copies = keys[i].Comment, append([]string{keys[i].Path}, keys[i].copies...)
			keys[i] = key
		} else {
			keys = append(keys, key)
		}
	}
	return keys
}

// AddKey lists a private key file from anywhere on this computer. The file is
// neither copied nor changed, and passphrase is only used to read it here.
func (m *Manager) AddKey(name, path, passphrase string) error {
	path, err := filePath(path, "choose a private key file")
	if err != nil {
		return err
	}
	if strings.TrimSpace(name) == "" {
		name = filepath.Base(path)
	}
	public, encrypted, err := publicKeyOf(path, passphrase)
	if err != nil {
		return err
	}
	return m.listKey(savedKey{Name: name, Path: path, PublicKey: publicLine(public, name), Encrypted: encrypted}, ActivityImported)
}

func filePath(path, missing string) (string, error) {
	path = expandHome(strings.TrimSpace(path))
	if path == "" {
		return "", errors.New(missing)
	}
	if !filepath.IsAbs(path) {
		return "", errors.New("enter the full path of the file")
	}
	return filepath.Clean(path), nil
}

// listKey adds a key or certificate to the list.
func (m *Manager) listKey(k savedKey, action string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, o := range m.data.Keys {
		if o.id() == k.id() {
			what := "key"
			if k.CertPath != "" {
				what = "certificate"
			}
			return fmt.Errorf("this %s is already in the list as %q", what, o.Name)
		}
	}
	name, err := keyName(m.data.Keys, k.Name, "")
	if err != nil {
		return err
	}
	k.Name = name
	next := m.data
	next.Keys = append(slices.Clone(m.data.Keys), k)
	// The user wants it back.
	next.RemovedKeys = slices.DeleteFunc(slices.Clone(m.data.RemovedKeys), func(id string) bool { return id == k.id() })
	if err := m.saveLocked(next); err != nil {
		return err
	}
	m.keyLog().add(KeyActivity{Action: action, KeyID: k.id(), Name: k.Name})
	return nil
}

// InspectKey tells what adding the file, with a certificate when certPath is
// set, would list. It keeps nothing.
func (m *Manager) InspectKey(path, certPath, passphrase string) (LocalKey, error) {
	saved := savedKey{Path: path}
	if certPath != "" {
		var err error
		if saved, _, err = certificateAt(certPath, path, passphrase); err != nil {
			return LocalKey{}, err
		}
	} else {
		path, err := filePath(path, "choose a private key file")
		if err != nil {
			return LocalKey{}, err
		}
		public, encrypted, err := publicKeyOf(path, passphrase)
		if err != nil {
			return LocalKey{}, err
		}
		saved = savedKey{Path: path, PublicKey: publicLine(public, ""), Encrypted: encrypted}
	}
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(saved.PublicKey))
	if err != nil {
		return LocalKey{}, err
	}
	key := LocalKey{Path: saved.Path, PublicKey: strings.TrimSpace(saved.PublicKey), Encrypted: saved.Encrypted, CertPath: saved.CertPath, ServerIDs: []string{}}
	key.ID = saved.id()
	key.describe(public)
	if saved.CertPath != "" {
		key.Certificate = saved.certificate(public)
	}
	return key, nil
}

// RenameKey changes the name a key has here. A key that was only found in
// ~/.ssh is put in the list with it.
func (m *Manager) RenameKey(id, name string) error {
	m.mu.Lock()
	listed := slices.ContainsFunc(m.data.Keys, func(k savedKey) bool { return k.id() == id })
	m.mu.Unlock()
	if !listed {
		found, err := m.localKey(id)
		if err != nil {
			return err
		}
		if found.Path == "" {
			return errors.New("this key has no file; only the SSH agent holds it")
		}
		public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(found.PublicKey))
		if err != nil {
			return err
		}
		// Some formats hide even the public half without the passphrase.
		_, encrypted, _ := publicKeyOf(found.Path, "")
		name = strings.TrimSpace(name)
		return m.listKey(savedKey{Name: name, Path: found.Path, PublicKey: publicLine(public, name), Encrypted: encrypted}, ActivityRenamed)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.IndexFunc(m.data.Keys, func(k savedKey) bool { return k.id() == id })
	if i < 0 {
		return errKeyGone
	}
	name, err := keyName(m.data.Keys, name, id)
	if err != nil {
		return err
	}
	before := m.data.Keys[i].Name
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(m.data.Keys[i].PublicKey))
	if err != nil {
		return err
	}
	next := m.data
	next.Keys = slices.Clone(m.data.Keys)
	next.Keys[i].Name, next.Keys[i].PublicKey = name, publicLine(public, name)
	if err := m.saveLocked(next); err != nil {
		return err
	}
	m.keyLog().add(KeyActivity{Action: ActivityRenamed, KeyID: id, Name: name, Detail: "Was " + before})
	return nil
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
		if strings.EqualFold(k.Name, name) && k.id() != renamed {
			return "", fmt.Errorf("a key named %q is already in the list", k.Name)
		}
	}
	return name, nil
}

func publicLine(public ssh.PublicKey, comment string) string {
	return strings.TrimSpace(strings.TrimSpace(string(ssh.MarshalAuthorizedKey(public))) + " " + comment)
}

// RemovedKey is what was taken off the list, for those who keep a copy of how to
// sign in.
type RemovedKey struct {
	Paths    []string
	CertPath string
}

// Matches reports whether s signs in with the removed key.
func (r RemovedKey) Matches(s Server) bool {
	return slices.ContainsFunc(r.Paths, func(path string) bool { return s.uses(path, r.CertPath) })
}

// RemoveKey takes a key off the list, also one that was only found in ~/.ssh,
// and off the servers that sign in with it. They stay, with no way to sign in
// until the user chooses one. The key file, the SSH agent and what is connected
// are left alone. confirmed are the servers the user was shown.
func (m *Manager) RemoveKey(id string, confirmed []string) (RemovedKey, error) {
	key, err := m.localKey(id)
	if err != nil {
		return RemovedKey{}, err
	}
	if key.Path == "" {
		return RemovedKey{}, errors.New("only the SSH agent holds this key; take it out with ssh-add -d")
	}
	removed := RemovedKey{Paths: append([]string{key.Path}, key.copies...), CertPath: key.CertPath}

	events, siblings, err := m.unlistKey(id, key, removed, confirmed)
	if err != nil {
		return RemovedKey{}, err
	}
	for _, e := range events {
		for _, o := range append(siblings, m) {
			o.forgetLinkSecrets(e.ServerID)
		}
		m.keyLog().add(e)
	}
	m.keyLog().add(KeyActivity{Action: ActivityRemoved, KeyID: id, Name: key.name()})
	return removed, nil
}

// unlistKey saves the removal in one step and returns which servers lost the key.
func (m *Manager) unlistKey(id string, key LocalKey, removed RemovedKey, confirmed []string) (events []KeyActivity, siblings []*Manager, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.data
	next.Keys = slices.DeleteFunc(slices.Clone(m.data.Keys), func(k savedKey) bool { return k.id() == id })
	next.Servers = slices.Clone(m.data.Servers)
	for i, s := range next.Servers {
		// Another entry for the same file, after the file was replaced.
		if !removed.Matches(s) || slices.ContainsFunc(next.Keys, func(k savedKey) bool { return s.uses(k.Path, k.CertPath) }) {
			continue
		}
		if !slices.Contains(confirmed, s.ID) {
			return nil, nil, fmt.Errorf("%s signs in with this key too by now; look at the servers again", s.Name)
		}
		next.Servers[i].KeyPath, next.Servers[i].CertPath = "", ""
		events = append(events, KeyActivity{Action: ActivityUnassigned, KeyID: id, Name: key.name(), Server: s.Name, ServerID: s.ID})
	}
	if key.CertPath == "" && !slices.Contains(m.data.RemovedKeys, id) {
		next.RemovedKeys = append(slices.Clone(m.data.RemovedKeys), id)
	}
	if err := m.saveLocked(next); err != nil {
		return nil, nil, err
	}
	for _, e := range events {
		// The passphrase was typed for this key.
		delete(m.secrets, e.ServerID)
	}
	return events, slices.Clone(m.siblings), nil
}

// forgetLinkSecrets makes the SFTP links to a server ask again.
func (m *Manager) forgetLinkSecrets(serverID string) {
	m.mu.Lock()
	links := slices.Collect(maps.Values(m.links))
	m.mu.Unlock()
	for _, l := range links {
		l.mu.Lock()
		if l.info.ServerID == serverID && l.info.Protocol == ProtocolSFTP {
			l.secret = ""
		}
		l.mu.Unlock()
	}
}

func (k LocalKey) name() string {
	if k.Name != "" {
		return k.Name
	}
	return filepath.Base(k.Path)
}

// removedBefore finds the keys that a version without RemovedKeys took off the
// list: only its activity tells.
func (m *Manager) removedBefore() []string {
	last := map[string]string{}
	for _, e := range slices.Backward(m.KeyActivity()) {
		switch e.Action {
		case ActivityCreated, ActivityImported, ActivityRenamed, ActivityRemoved:
			last[e.KeyID] = e.Action
		}
	}
	ids := []string{}
	for id, action := range last {
		if action == ActivityRemoved && strings.HasPrefix(id, "SHA256:") {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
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
	if block, _ := pem.Decode(raw); block != nil {
		defer clear(block.Bytes)
		if bytes.Contains(block.Bytes, []byte("sk-ssh-ed25519@openssh.com")) || bytes.Contains(block.Bytes, []byte("sk-ecdsa-sha2-nistp256@openssh.com")) {
			return nil, false, errors.New("this key belongs to a FIDO2 device; load it with ssh-add and let the server sign in with the SSH agent")
		}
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
		local := LocalKey{Path: private, Comment: comment, PublicKey: line}
		local.describe(key)
		if i := slices.IndexFunc(keys, func(o LocalKey) bool { return o.ID == local.ID }); i >= 0 {
			keys[i].copies = append(keys[i].copies, private)
			continue
		}
		keys = append(keys, local)
	}
	return keys
}

// InstallKey lets a local key sign in to a server, as ssh-copy-id does.
func (m *Manager) InstallKey(ctx context.Context, id, keyID string) error {
	s, err := m.writable(id)
	if err != nil {
		return err
	}
	key, err := m.localKey(keyID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, servicesWait)
	defer cancel()
	res, err := m.run(ctx, s, scripts{linux: installKeyScript(key.PublicKey)}.build)
	if err != nil {
		return err
	}
	return commandProblem(res)
}

// AssignKey makes a server sign in with a key from now on, after a sign-in of
// its own proved that this works. When it does not, nothing is changed.
// Connections that are open go on as they are.
func (m *Manager) AssignKey(ctx context.Context, id, keyID, passphrase string) error {
	s, err := m.server(id)
	if err != nil {
		return err
	}
	key, err := m.localKey(keyID)
	if err != nil {
		return err
	}
	if key.Path == "" || key.Hardware {
		return errors.New("Nemesis cannot sign in with this key itself; let the server use the SSH agent")
	}
	next := s
	next.Auth, next.KeyPath, next.CertPath = AuthKey, key.Path, key.CertPath
	// A Manager for this one call: a refusal must not block the saved server.
	trial := &Manager{dir: m.dir, secrets: map[string]string{id: passphrase}}
	ctx, cancel := context.WithTimeout(ctx, dialTimeout+handshakeTimeout)
	defer cancel()
	client, err := trial.dial(ctx, next, &conn{})
	if err != nil {
		return err
	}
	_ = client.Close()
	if now, err := m.server(id); err != nil || !reflect.DeepEqual(now, s) {
		return errors.New("the server was changed meanwhile; try again")
	}
	if _, err := m.Update(next); err != nil {
		return err
	}
	if passphrase != "" {
		m.mu.Lock()
		m.secrets[id] = passphrase
		m.mu.Unlock()
	}
	m.conn(id).retry()
	return nil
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
