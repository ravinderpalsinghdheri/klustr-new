package servers

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func writePEM(t *testing.T, block *pem.Block) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "key.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(block), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAddKeyFormats(t *testing.T) {
	m := testManager(t)
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(ecKey)
	if err != nil {
		t.Fatal(err)
	}
	pkcs1 := x509.MarshalPKCS1PrivateKey(rsaKey)
	//nolint:staticcheck // Old keys are still encrypted this way.
	oldLocked, err := x509.EncryptPEMBlock(rand.Reader, "RSA PRIVATE KEY", pkcs1, []byte("pw"), x509.PEMCipherAES128)
	if err != nil {
		t.Fatal(err)
	}
	open, public := writeKey(t, "")
	locked, _ := writeKey(t, "pw")
	oldLockedPath := writePEM(t, oldLocked)

	for name, tt := range map[string]struct{ path, passphrase, want string }{
		"openssh":        {path: open},
		"openssh locked": {path: locked},
		"pkcs1":          {path: writePEM(t, &pem.Block{Type: "RSA PRIVATE KEY", Bytes: pkcs1})},
		"pkcs8":          {path: writePEM(t, &pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8})},
		"needs it":       {path: oldLockedPath, want: "enter the passphrase"},
		"wrong":          {path: oldLockedPath, passphrase: "no", want: "does not open"},
		"pkcs8 locked":   {path: writePEM(t, &pem.Block{Type: "ENCRYPTED PRIVATE KEY", Bytes: []byte("secretstuff")}), want: "not supported"},
		"garbage":        {path: writePEM(t, &pem.Block{Type: "CERTIFICATE", Bytes: []byte("secretstuff")}), want: "not a private key"},
		"folder":         {path: t.TempDir(), want: "not a private key"},
		"gone":           {path: filepath.Join(t.TempDir(), "none"), want: "none"},
		"relative":       {path: "id_test", want: "full path"},
		"empty":          {want: "choose"},
	} {
		err := newManagerAt(t.TempDir()).AddKey(name, tt.path, tt.passphrase)
		if tt.want == "" && err != nil || tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)) {
			t.Errorf("%s: %v, want %q", name, err, tt.want)
		}
	}
	ppk := filepath.Join(t.TempDir(), "key.ppk")
	if err := os.WriteFile(ppk, []byte("PuTTY-User-Key-File-3: ssh-ed25519\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.AddKey("ppk", ppk, ""); err == nil || !strings.Contains(err.Error(), "not supported") {
		t.Errorf("a PuTTY key: %v", err)
	}
	if err := m.AddKey("old", oldLockedPath, "pw"); err != nil {
		t.Errorf("with the passphrase: %v", err)
	}
	pub := filepath.Join(t.TempDir(), "id.pub")
	if err := os.WriteFile(pub, ssh.MarshalAuthorizedKey(public), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.AddKey("pub", pub, ""); err == nil || !strings.Contains(err.Error(), "public key") {
		t.Errorf("a public key: %v", err)
	}
}

func TestAddedKeysAreListedAndRemoved(t *testing.T) {
	m := testManager(t)
	path, public := writeKey(t, "pw")
	fingerprint := ssh.FingerprintSHA256(public)
	if err := m.AddKey(" Prod ", path, "pw"); err != nil {
		t.Fatal(err)
	}
	if err := m.AddKey("other", path, ""); err == nil {
		t.Error("the same key was added twice")
	}
	second, _ := writeKey(t, "")
	if err := m.AddKey("PROD", second, ""); err == nil {
		t.Error("a name was used twice")
	}

	// Other changes to the file keep the key.
	s, err := m.Add(Server{Host: "h", User: "me", Auth: AuthPassword}, "")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.SaveRunbook(Runbook{Name: "r", Script: "true"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Update(s); err != nil {
		t.Fatal(err)
	}
	if err := m.RemoveRunbook(r.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.Remove(s.ID); err != nil {
		t.Fatal(err)
	}

	m = newManagerAt(m.dir)
	keys := m.LocalKeys()
	if len(keys) != 1 || keys[0].Name != "Prod" || keys[0].Path != path || keys[0].Fingerprint != fingerprint ||
		keys[0].Type != ssh.KeyAlgoED25519 || !keys[0].Added || keys[0].Missing || !strings.HasSuffix(keys[0].PublicKey, " Prod") {
		t.Fatalf("keys = %+v", keys)
	}
	raw, err := os.ReadFile(filepath.Join(m.dir, "servers.json"))
	if err != nil {
		t.Fatal(err)
	}
	private, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(bytes.TrimSpace(private), []byte("\n")) {
		if bytes.Contains(raw, line) {
			t.Error("the private key was stored")
		}
	}

	if !keys[0].Encrypted {
		t.Error("the passphrase is not reported")
	}
	if err := m.AddKey("second", second, ""); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "Second", "a\nb"} {
		if err := m.RenameKey(fingerprint, name); err == nil {
			t.Errorf("renamed to %q", name)
		}
	}
	if err := m.RenameKey(fingerprint, "prod"); err != nil {
		t.Errorf("a change of case: %v", err)
	}
	if err := m.RenameKey(fingerprint, "Live"); err != nil {
		t.Fatal(err)
	}
	if keys := m.LocalKeys(); keys[0].Name != "Live" || !strings.HasSuffix(keys[0].PublicKey, " Live") || keys[1].Name != "second" {
		t.Errorf("after the rename: %+v", keys)
	}
	if _, err := m.RemoveKey(m.LocalKeys()[1].Fingerprint, nil); err != nil {
		t.Fatal(err)
	}

	if err := os.Rename(path, path+".moved"); err != nil {
		t.Fatal(err)
	}
	if keys := m.LocalKeys(); !keys[0].Missing {
		t.Error("a missing file is not reported")
	}
	if err := os.Rename(path+".moved", path); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RemoveKey(fingerprint, nil); err != nil {
		t.Fatal(err)
	}
	if keys := newManagerAt(m.dir).LocalKeys(); len(keys) != 0 {
		t.Errorf("still listed: %+v", keys)
	}
	if _, err := os.Stat(path); err != nil {
		t.Errorf("the key file was removed: %v", err)
	}
	if _, err := m.RemoveKey(fingerprint, nil); err == nil || m.RenameKey(fingerprint, "x") == nil {
		t.Error("changing a key that is gone succeeded")
	}
}
