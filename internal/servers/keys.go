package servers

import (
	"context"
	"errors"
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
}

// LocalKeys lists the key pairs in ~/.ssh and the keys in the SSH agent.
func (m *Manager) LocalKeys() []LocalKey {
	keys := []LocalKey{}
	if home, err := os.UserHomeDir(); err == nil {
		keys = keysIn(filepath.Join(home, ".ssh"))
	}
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
