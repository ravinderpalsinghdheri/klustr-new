package servers

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func home(t *testing.T) string {
	t.Helper()
	dir, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func actions(m *Manager) string {
	var all []string
	for _, e := range m.KeyActivity() {
		all = append(all, e.Action)
	}
	return strings.Join(all, " ")
}

func TestGenerateKey(t *testing.T) {
	m := testManager(t)
	const phrase = "a long phrase"
	for _, tt := range []struct{ name, kind, phrase, file, public string }{
		{"Production-Key", KeyTypeEd25519, "", "production_key", ssh.KeyAlgoED25519},
		{"Old servers", KeyTypeRSA, phrase, "old_servers", ssh.KeyAlgoRSA},
	} {
		path := filepath.Join(home(t), ".ssh", tt.file)
		if d := m.NewKeyDestination(tt.name); d.Path != path || d.Problem != "" {
			t.Errorf("destination = %+v", d)
		}
		key, err := m.GenerateKey(tt.name, tt.kind, tt.phrase)
		if err != nil {
			t.Fatal(err)
		}
		if key.Path != path || key.Name != tt.name || key.Type != tt.public || !key.Added || key.Encrypted != (tt.phrase != "") || key.Exposed {
			t.Errorf("%+v", key)
		}
		if tt.kind == KeyTypeRSA && key.Bits != 4096 {
			t.Errorf("%d bits", key.Bits)
		}
		if runtime.GOOS != "windows" {
			for p, want := range map[string]os.FileMode{path: 0o600, path + ".pub": 0o644, filepath.Dir(path): 0o700} {
				if info, err := os.Stat(p); err != nil || info.Mode().Perm() != want {
					t.Errorf("%s: %v, %v", p, info, err)
				}
			}
		}
		if _, err := exec.LookPath("ssh-keygen"); err == nil {
			out, err := exec.Command("ssh-keygen", "-y", "-P", tt.phrase, "-f", path).CombinedOutput()
			if err != nil || !strings.HasPrefix(string(out), strings.Join(strings.Fields(key.PublicKey)[:2], " ")) {
				t.Errorf("ssh-keygen: %s, %v", out, err)
			}
		}
	}
	if exec.Command("ssh-keygen", "-y", "-P", "wrong", "-f", filepath.Join(home(t), ".ssh", "old_servers")).Run() == nil {
		t.Error("another passphrase opens the key")
	}
	if got := actions(m); got != "created created" {
		t.Error(got)
	}
	// Neither file of ours says anything about the secrets.
	for _, name := range []string{"servers.json", "key-activity.json"} {
		raw, err := os.ReadFile(filepath.Join(m.dir, name))
		if err != nil || strings.Contains(string(raw), phrase) || strings.Contains(string(raw), "PRIVATE") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if keys := newManagerAt(m.dir).LocalKeys(); len(keys) != 2 || keys[0].Name == "" {
		t.Errorf("after a restart: %+v", keys)
	}
}

func TestGenerateKeyNeverReplaces(t *testing.T) {
	m := testManager(t)
	dir := filepath.Join(home(t), ".ssh")
	write(t, filepath.Join(dir, "mine"), "precious", 0o600)
	write(t, filepath.Join(dir, "half.pub"), "public", 0o644)
	if err := os.Symlink(filepath.Join(dir, "nowhere"), filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{
		"Mine": "already exists", "half": "already exists", "link": "already exists", "config": "not a name", "known_hosts": "not a name",
		"x.pub": "not a name", "": "letters or digits", "../..": "letters or digits", "...": "letters or digits",
	} {
		if d := m.NewKeyDestination(name); !strings.Contains(d.Problem, want) {
			t.Errorf("%q: %+v", name, d)
		}
		_, err := m.GenerateKey(name, KeyTypeEd25519, "")
		wantErr(t, err, want)
	}
	if d := m.NewKeyDestination("../../etc/x"); filepath.Dir(d.Path) != dir {
		t.Errorf("leaves the folder: %s", d.Path)
	}
	_, err := m.GenerateKey("short", KeyTypeEd25519, "abc")
	wantErr(t, err, "at least 5")
	_, err = m.GenerateKey("dsa", "dsa", "")
	wantErr(t, err, "unknown key type")
	if raw, _ := os.ReadFile(filepath.Join(dir, "mine")); string(raw) != "precious" {
		t.Errorf("the file was changed: %s", raw)
	}
	if files, _ := os.ReadDir(dir); len(files) != 3 {
		t.Errorf("left behind: %v", files)
	}
}

func TestCredentialList(t *testing.T) {
	m := testManager(t)
	path, _ := writeKey(t, "")
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	seen, err := m.InspectKey(path, "", "")
	if err != nil || seen.Type != ssh.KeyAlgoED25519 || seen.Encrypted || !seen.Exposed && runtime.GOOS != "windows" {
		t.Fatalf("%+v, %v", seen, err)
	}
	if len(m.LocalKeys()) != 0 {
		t.Error("looking at a key added it")
	}
	if err := m.AddKey("Work", path, ""); err != nil {
		t.Fatal(err)
	}
	// A key in ~/.ssh can be named, and a server may write its path with ~.
	if _, err := m.GenerateKey("found", KeyTypeEd25519, ""); err != nil {
		t.Fatal(err)
	}
	found := m.NewKeyDestination("other")
	id := ""
	for _, k := range m.LocalKeys() {
		if k.Name == "found" {
			id = k.ID
		}
	}
	if _, err := m.RemoveKey(id, nil); err != nil {
		t.Fatal(err)
	}
	for _, s := range []Server{{Host: "a", KeyPath: "~/.ssh/found"}, {Host: "b", KeyPath: filepath.Join(filepath.Dir(found.Path), "found")}, {Host: "c", KeyPath: path}} {
		s.User, s.Auth = "me", AuthKey
		if _, err := m.Add(s, ""); err != nil {
			t.Fatal(err)
		}
	}
	// As if it had never been in the list.
	m.data.RemovedKeys = nil
	if err := m.RenameKey(id, "Named"); err != nil {
		t.Fatal(err)
	}
	named, err := m.localKey(id)
	if err != nil || named.Name != "Named" || !named.Added || len(named.ServerIDs) != 2 {
		t.Errorf("%+v, %v", named, err)
	}
	if err := m.RenameKey(id, "Again"); err != nil {
		t.Fatal(err)
	}
	if e := m.KeyActivity()[0]; e.Action != ActivityRenamed || e.Name != "Again" || e.Detail != "Was Named" || e.At == "" || e.User == "" {
		t.Errorf("%+v", e)
	}
}

func TestRemoveKey(t *testing.T) {
	ts := newTestServer(t)
	m, connectedID := connected(t, ts)
	made, err := m.GenerateKey("Made", KeyTypeEd25519, "phrase")
	if err != nil {
		t.Fatal(err)
	}
	other, _ := writeKey(t, "")
	if err := m.AddKey("Other", other, ""); err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for name, path := range map[string]string{"own": made.Path, "tilde": "~/.ssh/" + filepath.Base(made.Path), "other": other} {
		s, err := m.Add(Server{Name: name, Host: name, User: "me", Auth: AuthKey, KeyPath: path}, "phrase")
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = s.ID
	}
	// A server that was not shown to the user stops the removal.
	if _, err := m.RemoveKey(made.ID, []string{ids["own"]}); err == nil || !strings.Contains(err.Error(), "tilde") {
		t.Fatalf("%v", err)
	}
	if k, err := m.localKey(made.ID); err != nil || len(k.ServerIDs) != 2 {
		t.Fatalf("a refused removal changed something: %+v, %v", k, err)
	}
	removed, err := m.RemoveKey(made.ID, []string{ids["own"], ids["tilde"]})
	if err != nil {
		t.Fatal(err)
	}
	if !removed.Matches(Server{Auth: AuthKey, KeyPath: made.Path}) || removed.Matches(Server{Auth: AuthKey, KeyPath: other}) || removed.Matches(Server{Auth: AuthKey}) {
		t.Errorf("%+v", removed)
	}
	if _, err := os.Stat(made.Path); err != nil {
		t.Errorf("the key file is gone: %v", err)
	}
	// Also after a restart, although the file is still in ~/.ssh.
	for _, m := range []*Manager{m, newManagerAt(m.dir)} {
		if keys := m.LocalKeys(); len(keys) != 1 || keys[0].Name != "Other" || !slices.Equal(keys[0].ServerIDs, []string{ids["other"]}) {
			t.Errorf("%+v", keys)
		}
		list, _ := m.List()
		if len(list) != 4 {
			t.Fatalf("%d servers", len(list))
		}
		for _, s := range list {
			if gone := s.ID == ids["own"] || s.ID == ids["tilde"]; s.NeedsSignIn() != gone {
				t.Errorf("%+v", s)
			}
		}
	}
	if m.secret(ids["own"]) != "" || m.secret(ids["other"]) != "phrase" {
		t.Error("the wrong passphrases were forgotten")
	}
	if status, err := m.Check(t.Context(), connectedID, false); err != nil || status.State != StateOnline {
		t.Errorf("%+v, %v", status, err)
	}
	if _, err := Dial(t.Context(), Server{Host: "own", Port: 22, User: "me", Auth: AuthKey}, ""); err == nil || err.Error() != ErrNoKey.Error() {
		t.Errorf("%v", err)
	}
	if e := m.KeyActivity()[:3]; e[0].Action != ActivityRemoved || e[1].Action != ActivityUnassigned || e[2].Action != ActivityUnassigned || e[1].Name != "Made" {
		t.Errorf("%+v", e)
	}
	// The server that lost it had no key to take away.
	if _, err := m.Update(Server{ID: ids["own"], Name: "own", Host: "own", User: "me", Auth: AuthAgent}); err != nil {
		t.Fatal(err)
	}
	if e := m.KeyActivity()[0]; e.Action != ActivityRemoved {
		t.Errorf("%+v", e)
	}
	// Adding the file brings it back, but to no server.
	if err := m.AddKey("Back", made.Path, "phrase"); err != nil {
		t.Fatal(err)
	}
	if k, err := m.localKey(made.ID); err != nil || k.Name != "Back" || len(k.ServerIDs) != 0 {
		t.Errorf("%+v, %v", k, err)
	}
}

// A key removed by a version that did not write it down stays away too, and so
// does one that was never added.
func TestRemoveFoundKey(t *testing.T) {
	m := testManager(t)
	made, err := m.GenerateKey("Made", KeyTypeEd25519, "")
	if err != nil {
		t.Fatal(err)
	}
	m.data.Keys, m.data.RemovedKeys = nil, nil
	if err := m.saveLocked(m.data); err != nil {
		t.Fatal(err)
	}
	if keys := newManagerAt(m.dir).LocalKeys(); len(keys) != 1 || keys[0].Added {
		t.Fatalf("%+v", keys)
	}
	if _, err := m.RemoveKey(made.ID, nil); err != nil || len(m.LocalKeys()) != 0 {
		t.Fatalf("%v, %+v", err, m.LocalKeys())
	}
	m.data.RemovedKeys = nil
	if err := m.saveLocked(m.data); err != nil {
		t.Fatal(err)
	}
	if keys := newManagerAt(m.dir).LocalKeys(); len(keys) != 0 {
		t.Errorf("%+v", keys)
	}
}

// What is open goes on after the key was removed, and a new sign-in waits for the
// user to choose another way.
func TestRemoveKeyInUse(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	drop := func() {
		t.Helper()
		ts.dropAll()
		eventually(t, "the connection to end", func() bool { _, ok := m.livePlatform(id); return !ok })
	}
	path, public := writeKey(t, "")
	ts.key = public
	if err := m.AddKey("Work", path, ""); err != nil {
		t.Fatal(err)
	}
	key := m.LocalKeys()[0]
	if err := m.AssignKey(t.Context(), id, key.ID, ""); err != nil {
		t.Fatal(err)
	}
	drop()
	if status, _ := m.Check(t.Context(), id, true); status.State != StateOnline {
		t.Fatalf("%+v", status)
	}
	// One transfer connection here and one in the Dedicated FTP/SFTP window.
	center := m.Sibling()
	login := FileLogin{ServerID: id, Protocol: ProtocolSFTP}
	links := map[*Manager]string{m: openLink(t, m, login, "").ID, center: openLink(t, center, login, "").ID}
	if _, err := m.RemoveKey(key.ID, []string{id}); err != nil {
		t.Fatal(err)
	}
	for m, link := range links {
		if _, err := m.ListFiles(t.Context(), link, ""); err != nil {
			t.Errorf("an open transfer connection ended: %v", err)
		}
		if _, err := m.CloseFileLink(link); err != nil {
			t.Fatal(err)
		}
		if l, err := m.OpenFileLink(t.Context(), login, ""); err == nil && l.State == LinkConnected {
			t.Error("a transfer connection signed in with the removed key")
		}
	}
	if status, _ := m.Check(t.Context(), id, true); status.State != StateOnline {
		t.Errorf("the open connection ended: %+v", status)
	}
	drop()
	if status, _ := m.Check(t.Context(), id, true); status.State != StateAuth || status.Problem != ErrNoKey.Error() || status.Needs != "" {
		t.Errorf("%+v", status)
	}
	if err := m.AddKey("Again", path, ""); err != nil {
		t.Fatal(err)
	}
	if err := m.AssignKey(t.Context(), id, key.ID, ""); err != nil {
		t.Fatal(err)
	}
	if status, _ := m.Check(t.Context(), id, false); status.State != StateOnline {
		t.Errorf("%+v", status)
	}
}

// certificate signs key and stores the certificate.
func certificate(t *testing.T, ca ssh.Signer, key ssh.PublicKey, change func(c *ssh.Certificate)) string {
	t.Helper()
	c := &ssh.Certificate{
		Key: key, Serial: 7, CertType: ssh.UserCert, KeyId: "me@work", ValidPrincipals: []string{"me"},
		ValidAfter: uint64(time.Now().Add(-time.Hour).Unix()), ValidBefore: uint64(time.Now().Add(time.Hour).Unix()),
	}
	if change != nil {
		change(c)
	}
	if err := c.SignCert(rand.Reader, ca); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "id-cert.pub")
	if err := os.WriteFile(path, ssh.MarshalAuthorizedKey(c), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCertificateSignsIn(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	ca := newSigner(t)
	ts.ca = ca.PublicKey()
	path, public := writeKey(t, "phrase")
	good := certificate(t, ca, public, nil)
	if err := m.AddCertificate("Work", good, path, "phrase"); err != nil {
		t.Fatal(err)
	}
	keys := m.LocalKeys()
	if len(keys) != 1 || keys[0].Certificate == nil {
		t.Fatalf("%+v", keys)
	}
	info := keys[0].Certificate
	if info.Status != CertValid || info.KeyID != "me@work" || info.Serial != "7" || !slices.Equal(info.Principals, []string{"me"}) ||
		info.CAFingerprint != ssh.FingerprintSHA256(ca.PublicKey()) || info.ValidTo == "" || keys[0].Fingerprint != ssh.FingerprintSHA256(public) {
		t.Errorf("%+v", info)
	}
	// The key alone is another credential, which this server refuses.
	if err := m.AddKey("Work key", path, ""); err != nil {
		t.Fatal(err)
	}
	wantErr(t, m.AssignKey(t.Context(), id, ssh.FingerprintSHA256(public), "phrase"), "refused")
	if err := m.AssignKey(t.Context(), id, keys[0].ID, "phrase"); err != nil {
		t.Fatal(err)
	}
	s, _ := m.server(id)
	if s.CertPath != good || s.KeyPath != path {
		t.Errorf("%+v", s)
	}
	for _, k := range m.LocalKeys() {
		if want := k.CertPath != ""; slices.Contains(k.ServerIDs, id) != want {
			t.Errorf("%s is used by %v", k.Name, k.ServerIDs)
		}
	}
	// Saving it again as the main window does keeps the certificate.
	if s, err := m.Update(s); err != nil || s.CertPath != good {
		t.Errorf("%+v, %v", s, err)
	}
	if again := newManagerAt(m.dir); again.data.Servers[0].CertPath != good || again.data.Keys[0].CertPath != good {
		t.Error("not kept")
	}
	// Removing the certificate leaves the entry of its key.
	if _, err := m.RemoveKey(keys[0].ID, []string{id}); err != nil {
		t.Fatal(err)
	}
	if s, _ := m.server(id); !s.NeedsSignIn() || s.CertPath != "" {
		t.Errorf("%+v", s)
	}
	if left := newManagerAt(m.dir).LocalKeys(); len(left) != 1 || left[0].Name != "Work key" || len(left[0].ServerIDs) != 0 {
		t.Errorf("%+v", left)
	}
}

func TestRSACertificateSignsIn(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	ca := newSigner(t)
	ts.ca = ca.PublicKey()
	key, err := m.GenerateKey("rsa", KeyTypeRSA, "")
	if err != nil {
		t.Fatal(err)
	}
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(key.PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	path := certificate(t, ca, public, nil)
	if err := m.AddCertificate("", path, key.Path, ""); err != nil {
		t.Fatal(err)
	}
	if err := m.AssignKey(t.Context(), id, certID(path), ""); err != nil {
		t.Fatal(err)
	}
}

func TestCertificateProblems(t *testing.T) {
	m := testManager(t)
	ca := newSigner(t)
	path, public := writeKey(t, "")
	_, otherKey := writeKey(t, "")
	plain := filepath.Join(t.TempDir(), "id.pub")
	write(t, plain, string(ssh.MarshalAuthorizedKey(public)), 0o644)
	tls := filepath.Join(t.TempDir(), "tls.pem")
	write(t, tls, "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n", 0o644)
	for name, tt := range map[string]struct{ cert, key, want string }{
		"other key":  {certificate(t, ca, otherKey, nil), path, "another private key"},
		"host":       {certificate(t, ca, public, func(c *ssh.Certificate) { c.CertType = ssh.HostCert }), path, "for a server"},
		"plain":      {plain, path, "plain public key"},
		"tls":        {tls, path, "TLS certificate"},
		"private":    {path, path, "not an SSH certificate"},
		"gone":       {filepath.Join(t.TempDir(), "none"), path, "none"},
		"no key":     {certificate(t, ca, public, nil), "", "choose the private key"},
		"no file":    {"", path, "choose a certificate"},
		"key is pub": {certificate(t, ca, public, nil), plain, "public key"},
	} {
		if err := m.AddCertificate(name, tt.cert, tt.key, ""); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for want, change := range map[string]func(*ssh.Certificate){
		CertExpired:     func(c *ssh.Certificate) { c.ValidBefore = uint64(time.Now().Add(-time.Minute).Unix()) },
		CertNotYetValid: func(c *ssh.Certificate) { c.ValidAfter = uint64(time.Now().Add(time.Minute).Unix()) },
		CertValid: func(c *ssh.Certificate) {
			c.ValidAfter, c.ValidBefore = 0, ssh.CertTimeInfinity
		},
	} {
		key, err := m.InspectKey(path, certificate(t, ca, public, change), "")
		if err != nil || key.Certificate.Status != want {
			t.Errorf("%s: %+v, %v", want, key.Certificate, err)
			continue
		}
		if want == CertValid && (key.Certificate.ValidTo != "" || key.Certificate.ValidFrom != "") {
			t.Errorf("%+v", key.Certificate)
		}
	}
	// An expired one is refused before the server is asked.
	s := Server{Auth: AuthKey, KeyPath: path, CertPath: certificate(t, ca, public, func(c *ssh.Certificate) { c.ValidBefore = 5 })}
	_, _, err := authMethod(s, "", func(ssh.PublicKey) {})
	wantErr(t, err, "expired")
}

func TestAssignKeyLeavesSessionsOpen(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	out, in := io.Pipe()
	defer out.Close()
	go func() { _, _ = io.Copy(io.Discard, out) }()
	closed := make(chan error, 1)
	if _, err := m.OpenTerminal(t.Context(), id, 80, 24, in, func(err error) { closed <- err }); err != nil {
		t.Fatal(err)
	}
	link := openLink(t, m, FileLogin{ServerID: id, Protocol: ProtocolSFTP}, "").ID
	live := ts.live()

	path, public := writeKey(t, "phrase")
	if err := m.AddKey("Work", path, ""); err != nil {
		t.Fatal(err)
	}
	keyID := ssh.FingerprintSHA256(public)
	before, _ := m.server(id)
	for want, phrase := range map[string]string{"passphrase": "", "does not open": "wrong", "refused": "phrase"} {
		wantErr(t, m.AssignKey(t.Context(), id, keyID, phrase), want)
	}
	if after, _ := m.server(id); after.Auth != before.Auth || m.secret(id) != ts.password {
		t.Errorf("a refused key was saved: %+v", after)
	}

	ts.mu.Lock()
	ts.key = public
	ts.mu.Unlock()
	if err := m.AssignKey(t.Context(), id, keyID, "phrase"); err != nil {
		t.Fatal(err)
	}
	if s, _ := m.server(id); s.Auth != AuthKey || s.KeyPath != path || m.secret(id) != "phrase" {
		t.Errorf("%+v", s)
	}
	time.Sleep(200 * time.Millisecond)
	select {
	case err := <-closed:
		t.Fatalf("the shell ended: %v", err)
	default:
	}
	names(t, m, link, ts.home)
	if ts.live() != live {
		t.Errorf("%d connections, had %d", ts.live(), live)
	}
	// What connects from now on uses the key.
	m.mu.Lock()
	c := m.conns[id]
	m.mu.Unlock()
	c.drop(c.client)
	if st, err := m.Check(t.Context(), id, false); err != nil || st.State != StateOnline {
		t.Errorf("%+v, %v", st, err)
	}
	if got := actions(m); got != "assigned used failed failed imported" {
		t.Error(got)
	}
	if used := m.KeyActivity()[1]; used.Name != "Work" || used.Server != "web" || used.KeyID != keyID {
		t.Errorf("%+v", used)
	}

	// Another account is another matter.
	s, _ := m.server(id)
	s.User = "other"
	if _, err := m.Update(s); err != nil {
		t.Fatal(err)
	}
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Error("the shell of the old account goes on")
	}
	if err := m.Remove(id); err != nil {
		t.Fatal(err)
	}
	if e := m.KeyActivity()[0]; e.Action != ActivityUnassigned || e.Name != "Work" || e.Server != "web" {
		t.Errorf("%+v", e)
	}
}

func TestHostKeyInfo(t *testing.T) {
	ts := newTestServer(t)
	m := testManager(t)
	s := addServer(t, m, ts, Server{Name: "web", User: "me", Auth: AuthPassword}, ts.password)
	info := func() HostKeyInfo { return m.HostKeys()[0] }
	if got := info(); got.Status != HostKeyMissing || got.Keys == nil {
		t.Errorf("%+v", got)
	}
	got, err := m.VerifyHostKey(t.Context(), s.ID)
	if err != nil || got.Status != HostKeyMissing || got.Offered.Fingerprint != ssh.FingerprintSHA256(ts.signer.PublicKey()) {
		t.Fatalf("%+v, %v", got, err)
	}
	if ts.loginCount() != 0 || len(m.HostKeys()[0].Keys) != 0 {
		t.Error("looking at the host key signed in or trusted it")
	}
	if err := m.TrustHostKey(s.ID, got.Offered.Fingerprint); err != nil {
		t.Fatal(err)
	}
	if got := info(); got.Status != HostKeyOnRecord || got.FirstSeen == "" || !got.Own || len(got.Keys) != 1 {
		t.Errorf("%+v", got)
	}
	if st, err := m.Check(t.Context(), s.ID, false); err != nil || st.State != StateOnline {
		t.Fatalf("%+v, %v", st, err)
	}
	if got := info(); got.Status != HostKeyVerified || got.LastVerified == "" {
		t.Errorf("%+v", got)
	}

	// The server comes back with another key: never trusted by itself.
	old := info().Keys[0]
	ts.mu.Lock()
	ts.signer = newSigner(t)
	ts.mu.Unlock()
	got, err = m.VerifyHostKey(t.Context(), s.ID)
	if err != nil || got.Status != HostKeyOther || got.Offered.Fingerprint == old.Fingerprint || got.Keys[0] != old {
		t.Errorf("%+v, %v", got, err)
	}
	wantErr(t, m.TrustHostKey(s.ID, got.Offered.Fingerprint), "another key")
	if again := newManagerAt(m.dir).HostKeys()[0]; again.Status != HostKeyOther {
		t.Errorf("after a restart: %+v", again)
	}
	if err := m.ForgetHostKey(s.ID); err != nil {
		t.Fatal(err)
	}
	if got := info(); got.Status != HostKeyMissing || got.FirstSeen != "" {
		t.Errorf("%+v", got)
	}

	// A key from the user's own file has no first time, and is not ours.
	line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(ts.signer.PublicKey())))
	write(t, filepath.Join(home(t), ".ssh", "known_hosts"), "["+s.Host+"]:"+strings.TrimPrefix(address(s), s.Host+":")+" "+line+"\n", 0o600)
	if got, err := m.VerifyHostKey(t.Context(), s.ID); err != nil || got.Status != HostKeyVerified || got.Own || got.FirstSeen != "" {
		t.Errorf("%+v, %v", got, err)
	}
	ts.stop()
	_, err = m.VerifyHostKey(t.Context(), s.ID)
	wantErr(t, err, "no connection")
}

func TestKeyActivityLimits(t *testing.T) {
	m := testManager(t)
	l := m.keyLog()
	for range 3 {
		l.add(KeyActivity{Action: ActivityUsed, KeyID: "k", ServerID: "a"})
	}
	l.add(KeyActivity{Action: ActivityUsed, KeyID: "k", ServerID: "b"})
	if got := actions(m); got != "used used" {
		t.Error(got)
	}
	l.data.Events = make([]KeyActivity, maxKeyActivity+20)
	l.add(KeyActivity{Action: ActivityFailed})
	raw, err := os.ReadFile(l.path)
	var saved keyLogData
	if err != nil || json.Unmarshal(raw, &saved) != nil || len(saved.Events) != maxKeyActivity || saved.Events[maxKeyActivity-1].Action != ActivityFailed {
		t.Errorf("%d events, %v", len(saved.Events), err)
	}
	if info, err := os.Stat(l.path); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("%v, %v", info, err)
	}
}

func TestHardwareKeys(t *testing.T) {
	dir := t.TempDir()
	for name, raw := range map[string]string{"hidraw0": "\x05\x01\x09\x06", "hidraw1": "\x06\xd0\xf1\x09\x01"} {
		write(t, filepath.Join(dir, name, "device", "report_descriptor"), raw, 0o644)
	}
	if n := securityKeysIn(dir); n != 1 {
		t.Errorf("%d devices", n)
	}
	small, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Skip(err)
	}
	public, err := ssh.NewPublicKey(small.Public())
	if err != nil {
		t.Fatal(err)
	}
	k := LocalKey{}
	k.describe(public)
	if k.Bits != 1024 || k.Hardware {
		t.Errorf("%+v", k)
	}
}
