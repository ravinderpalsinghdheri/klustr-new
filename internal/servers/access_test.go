//go:build linux

package servers

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// inContainer keeps tests that change owners off the machine of whoever runs
// them. They need the accounts app and web, and go once as root and once not.
func inContainer(t *testing.T) {
	t.Helper()
	if os.Getenv("KLUSTR_TEST_CONTAINER") != "1" {
		t.Skip("only in a throwaway container with KLUSTR_TEST_CONTAINER=1")
	}
}

// stateOf is mode, owner and group, such as "755 root:root".
func stateOf(t *testing.T, p string) string {
	t.Helper()
	info, err := os.Lstat(p)
	if err != nil {
		t.Fatal(err)
	}
	st := info.Sys().(*syscall.Stat_t)
	owner, group := fmt.Sprint(st.Uid), fmt.Sprint(st.Gid)
	if u, err := user.LookupId(owner); err == nil {
		owner = u.Username
	}
	if g, err := user.LookupGroupId(group); err == nil {
		group = g.Name
	}
	return fmt.Sprintf("%o %s:%s", unixPerm(info.Mode()), owner, group)
}

func checkAccess(t *testing.T, m *Manager, id, dir string) {
	t.Helper()
	root := os.Geteuid() == 0
	me, _ := user.Current()
	own := " " + me.Username + ":" + me.Username
	change := func(c AccessChange, names ...string) error { return m.ChangeAccess(t.Context(), id, dir, names, c, "") }
	ok := func(c AccessChange, names ...string) {
		t.Helper()
		if err := change(c, names...); err != nil {
			t.Fatalf("%+v: %v", c, err)
		}
	}
	want := func(what string, wants map[string]string) {
		t.Helper()
		for name, state := range wants {
			if !strings.Contains(state, ":") {
				state += own
			}
			if got := stateOf(t, dir+"/"+name); got != state {
				t.Errorf("%s: %s is %s, want %s", what, name, got, state)
			}
		}
	}
	outside := filepath.Dir(dir) + "/outside"
	write(t, outside+"/f", "x", 0o644)
	write(t, dir+"/"+oddName, "x", 0o644)
	write(t, dir+"/tree/a", "x", 0o644)
	write(t, dir+"/tree/sub/b", "x", 0o600)
	for _, link := range []string{dir + "/tree/way", dir + "/way"} {
		if err := os.Symlink(outside, link); err != nil {
			t.Fatal(err)
		}
	}
	all := func(mode string) AccessChange { return AccessChange{Mode: mode} }

	ok(all("755"), oddName)
	want("644 to 755", map[string]string{oddName: "755"})
	ok(all("750"), oddName)
	want("custom 750", map[string]string{oddName: "750"})
	ok(all("2770"), "tree")
	want("one folder", map[string]string{"tree": "2770", "tree/a": "644", "tree/sub": "755"})

	deep := func(mode, scope string) AccessChange { return AccessChange{Mode: mode, Recursive: true, Scope: scope} }
	ok(deep("750", ""), "tree", oddName)
	want("recursive", map[string]string{"tree": "750", "tree/sub": "750", "tree/a": "750", "tree/sub/b": "750", oddName: "750"})
	ok(deep("600", ScopeFiles), "tree", oddName)
	want("only files", map[string]string{"tree": "750", "tree/sub": "750", "tree/a": "600", "tree/sub/b": "600", oddName: "600"})
	ok(deep("500", ScopeFolders), "tree", oddName)
	want("only folders", map[string]string{"tree": "500", "tree/sub": "500", "tree/a": "600", oddName: "600"})
	ok(deep("000", ""), "tree")
	want("closed", map[string]string{"tree": "0"})
	ok(deep("755", ""), "tree")
	want("opened again", map[string]string{"tree": "755", "tree/sub": "755", "tree/sub/b": "755"})
	ok(AccessChange{Mode: "640"}, oddName)

	count, err := m.CountTree(t.Context(), id, dir, []string{"tree", "way"})
	if want := (TreeCount{Files: 2, Folders: 2, Links: 2, Complete: true}); err != nil || count != want {
		t.Errorf("count = %+v, %v", count, err)
	}
	got, err := m.ReadAccess(t.Context(), id, dir, []string{oddName, "tree"})
	if err != nil || got.Problem != "" || got.User != me.Username || got.Root != root || len(got.Items) != 2 || got.Items[1] != (OwnedItem{"tree", me.Username, me.Username, me.Uid, me.Gid, "755"}) {
		t.Errorf("access = %+v, %v", got, err)
	}
	app, _ := user.Lookup("app")
	for _, c := range []struct {
		text           string
		group, numeric bool
		want           Account
	}{
		{"root", false, false, Account{Name: "root", ID: "0"}},
		{"0", false, true, Account{Name: "root", ID: "0"}},
		{app.Uid, false, true, Account{Name: "app", ID: app.Uid}},
		{"000" + app.Gid, true, true, Account{Name: "app", ID: app.Gid}},
		{"app", true, false, Account{Name: "app", ID: app.Gid}},
	} {
		if got, err := m.ResolveAccount(t.Context(), id, c.text, c.group, c.numeric); err != nil || got != c.want {
			t.Errorf("%s = %+v, %v, want %+v", c.text, got, err, c.want)
		}
	}
	for text, problem := range map[string]string{"4242": "no user with UID 4242", "4294967295": "not a valid UID", "-1": "not a valid UID", "+1": "not a valid UID", "1;id": "not a valid UID", "root": "not a valid UID"} {
		if got, err := m.ResolveAccount(t.Context(), id, text, false, true); err != nil || !strings.Contains(got.Problem, problem) || got.ID != "" {
			t.Errorf("UID %s = %+v, %v", text, got, err)
		}
	}
	for text, problem := range map[string]string{"nobody-here": "no group named", "1000": "choose UID / GID", "ro.t": "no group named", "$(id)": "not a valid group name", "-R": "not a valid group name"} {
		if got, err := m.ResolveAccount(t.Context(), id, text, true, false); err != nil || !strings.Contains(got.Problem, problem) || got.ID != "" {
			t.Errorf("group %s = %+v, %v", text, got, err)
		}
	}

	set := func(owner, group string) AccessChange { return AccessChange{Owner: owner, Group: group} }
	if root {
		ok(set("app", ""), oddName)
		want("owner only", map[string]string{oddName: "640 app:root"})
		ok(set("", "web"), oddName)
		want("group only", map[string]string{oddName: "640 app:web"})
		ok(set("web", "app"), oddName)
		want("owner and group", map[string]string{oddName: "640 web:app"})
		ok(AccessChange{Owner: "app", Group: "web", Mode: "4755"}, oddName)
		want("all three", map[string]string{oddName: "4755 app:web"})
		web, _ := user.Lookup("web")
		ids := func(uid, gid string) AccessChange { return AccessChange{Owner: uid, Group: gid, Numeric: true} }
		ok(ids(web.Uid, app.Gid), oddName)
		want("UID and GID", map[string]string{oddName: "755 web:app"})
		ok(ids("0", ""), oddName)
		want("only a UID", map[string]string{oddName: "755 root:app"})
		ok(ids("", web.Gid), oddName)
		want("only a GID", map[string]string{oddName: "755 root:web"})
		ok(AccessChange{Owner: web.Uid, Group: web.Gid, Numeric: true, Recursive: true}, "tree")
		want("recursive IDs", map[string]string{"tree": "755 web:web", "tree/sub/b": "755 web:web"})
		ok(AccessChange{Owner: "app", Group: "web", Mode: "750", Recursive: true}, "tree", "way")
		want("recursive", map[string]string{"tree": "750 app:web", "tree/sub": "750 app:web", "tree/a": "750 app:web", "tree/sub/b": "750 app:web", "tree/way": "777 app:web"})
		ok(AccessChange{Owner: "web", Recursive: true, Scope: ScopeFiles}, "tree")
		ok(AccessChange{Group: "app", Recursive: true, Scope: ScopeFolders}, "tree")
		want("by kind", map[string]string{"tree": "750 app:app", "tree/sub": "750 app:app", "tree/a": "750 web:web"})
	} else {
		err := change(set("root", ""), oddName)
		wantErr(t, err, "Operation not permitted")
		wantErr(t, err, "Only an administrator")
		wantErr(t, change(set("", "root"), oddName), "Operation not permitted")
		want("refused", map[string]string{oddName: "640"})
	}
	if a, b := stateOf(t, outside), stateOf(t, outside+"/f"); a != "755"+own || b != "644"+own {
		t.Errorf("a link was followed: %s, %s", a, b)
	}

	before := stateOf(t, dir+"/"+oddName)
	wantErr(t, change(AccessChange{Owner: "no-such-user", Mode: "777"}, oddName), "no user named no-such-user")
	wantErr(t, change(AccessChange{Owner: "4242", Mode: "777", Numeric: true}, oddName), "no user with UID 4242")
	wantErr(t, change(AccessChange{Group: "4242", Mode: "777", Numeric: true}, oddName), "no group with GID 4242")
	wantErr(t, change(AccessChange{Group: "no-such-group", Mode: "777"}, oddName), "no group named no-such-group")
	for _, bad := range []AccessChange{set("-R", ""), set("a b", ""), set("a:b", ""), set("", "$(id)"), all("888"), all("77777"), all("7"), {}} {
		if err := change(bad, oddName); err == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
	wantErr(t, change(all("755"), "../outside"), "not a valid name")
	wantErr(t, change(set("", me.Username), "gone"), "No such file")
	m.SetReadOnly(true)
	wantErr(t, change(set("", me.Username), oddName), "read-only")
	m.SetReadOnly(false)
	if after := stateOf(t, dir+"/"+oddName); after != before {
		t.Errorf("refused changes made %s out of %s", after, before)
	}
}

func TestAccess(t *testing.T) {
	inContainer(t)
	t.Run("this computer", func(t *testing.T) {
		m, dir := testManager(t), workDir(t, t.TempDir())
		checkAccess(t, m, "", dir)
		// In place of the one that asks for a password on the screen.
		bin := t.TempDir()
		write(t, bin+"/pkexec", "#!/bin/sh\nexit 126\n", 0o755)
		t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
		write(t, dir+"/f", "x", 0o644)
		admin := AccessChange{Owner: "app", Group: "web", Mode: "600", Admin: true}
		wantErr(t, m.ChangeAccess(t.Context(), "", dir, []string{"f"}, admin, ""), "cancelled or refused")
		write(t, bin+"/pkexec", "#!/bin/sh\nexec sudo -n \"$@\"\n", 0o755)
		if err := m.ChangeAccess(t.Context(), "", dir, []string{"f"}, admin, ""); err != nil || stateOf(t, dir+"/f") != "600 app:web" {
			t.Errorf("as administrator: %v, %s", err, stateOf(t, dir+"/f"))
		}
	})
	t.Run("SFTP", func(t *testing.T) {
		ts := newTestServer(t)
		// The real one of the container.
		if err := os.Remove(ts.bin + "/sudo"); err != nil {
			t.Fatal(err)
		}
		m, ids := signedIn(t, ts)
		link := openLink(t, m, FileLogin{ServerID: ids[0], Protocol: ProtocolSFTP}, "")
		dir := workDir(t, ts.home)
		checkAccess(t, m, link.ID, dir)
		write(t, dir+"/f", "x", 0o644)
		admin := AccessChange{Owner: "app", Group: "web", Mode: "600", Admin: true}
		if err := m.ChangeAccess(t.Context(), link.ID, dir, []string{"f"}, admin, ""); err != nil || stateOf(t, dir+"/f") != "600 app:web" {
			t.Errorf("with sudo: %v, %s", err, stateOf(t, dir+"/f"))
		}
	})
	t.Run("a server without commands", func(t *testing.T) {
		ts := newTestServer(t)
		ts.stub(t, "uname", "exit 1")
		m, ids := signedIn(t, ts)
		dir := workDir(t, ts.home)
		write(t, dir+"/f", "x", 0o644)
		if err := m.ChangeAccess(t.Context(), ids[0], dir, []string{"f"}, AccessChange{Mode: "755"}, ""); err != nil || !strings.HasPrefix(stateOf(t, dir+"/f"), "755 ") {
			t.Errorf("plain permissions: %v", err)
		}
		wantErr(t, m.ChangeAccess(t.Context(), ids[0], dir, []string{"f"}, AccessChange{Owner: "root"}, ""), "does not run commands")
		if got, err := m.ReadAccess(t.Context(), ids[0], dir, []string{"f"}); err != nil || got.Problem == "" {
			t.Errorf("access = %+v, %v", got, err)
		}
	})
}

// TestSudo needs the real sudo, the accounts free (no password), pass and odd
// (password "sudo pw"), and none (not in sudoers), all with that password.
func TestSudo(t *testing.T) {
	inContainer(t)
	if os.Geteuid() != 0 {
		t.Skip("one run, which goes through the accounts itself, is enough")
	}
	const pw = "sudo pw"
	m := testManager(t)
	port, _ := strconv.Atoi(os.Getenv("KLUSTR_TEST_SSH_PORT"))
	at := func(name, signIn string) string {
		t.Helper()
		as := Server{Name: name + " " + signIn, Host: "127.0.0.1", Port: port, User: name, Auth: AuthKey, KeyPath: "/keys/id"}
		if signIn != "" {
			as.Auth, as.KeyPath, as.Host = AuthPassword, "", "localhost"
		}
		s, err := m.Add(as, signIn)
		if err != nil {
			t.Fatal(err)
		}
		login := FileLogin{ServerID: s.ID, Protocol: ProtocolSFTP}
		link, err := m.OpenFileLink(t.Context(), login, signIn)
		if err == nil && link.State == StateHostKey {
			if err = m.TrustFileLinkHostKey(link.ID, link.HostKey.Fingerprint); err != nil {
				t.Fatal(err)
			}
			link, err = m.OpenFileLink(t.Context(), login, signIn)
		}
		if err != nil || link.State != LinkConnected {
			t.Fatalf("%s: %+v, %v", name, link, err)
		}
		return link.ID
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(dir), 0o755); err != nil {
		t.Fatal(err)
	}
	fresh := func() {
		t.Helper()
		_ = os.RemoveAll(dir + "/tree")
		write(t, dir+"/tree/sub/b", "x", 0o600)
		write(t, dir+"/f", "x", 0o644)
		_ = os.Chown(dir+"/f", 0, 0)
		_ = os.Chmod(dir+"/f", 0o644)
	}
	one := AccessChange{Mode: "755", Owner: "app", Group: "web", Admin: true}
	deep := AccessChange{Mode: "750", Owner: "app", Group: "web", Admin: true, Recursive: true}
	state := func(id, want string) {
		t.Helper()
		if got, err := m.CheckSudo(t.Context(), id); err != nil || got.State != want || (got.Problem == "") != (want == SudoReady || want == SudoPassword) {
			t.Errorf("sudo = %+v, %v, want %s", got, err, want)
		}
	}
	works := func(id, password string) {
		t.Helper()
		fresh()
		if err := m.ChangeAccess(t.Context(), id, dir, []string{"f", "tree"}, one, password); err != nil {
			t.Fatal(err)
		}
		if a, b := stateOf(t, dir+"/f"), stateOf(t, dir+"/tree/sub"); a != "755 app:web" || b != "755 root:root" {
			t.Errorf("only the selected items: %s, %s", a, b)
		}
		if err := m.ChangeAccess(t.Context(), id, dir, []string{"tree"}, deep, password); err != nil {
			t.Fatal(err)
		}
		if a, b := stateOf(t, dir+"/tree/sub"), stateOf(t, dir+"/tree/sub/b"); a != "750 app:web" || b != "750 app:web" {
			t.Errorf("recursive: %s, %s", a, b)
		}
	}
	refused := func(id, password string, want error) {
		t.Helper()
		fresh()
		for _, c := range []AccessChange{one, deep, {Mode: "777", Admin: true}} {
			if err := m.ChangeAccess(t.Context(), id, dir, []string{"f", "tree"}, c, password); !errors.Is(err, want) {
				t.Errorf("%+v = %v, want %v", c, err, want)
			}
		}
		if got := stateOf(t, dir+"/f"); got != "644 root:root" {
			t.Errorf("changed all the same: %s", got)
		}
	}
	free := at("free", "")
	state(free, SudoReady)
	works(free, "")
	fresh()
	wantErr(t, m.ChangeAccess(t.Context(), free, dir, []string{"f"}, AccessChange{Mode: "777"}, ""), "ermission denied")
	wantErr(t, m.ChangeAccess(t.Context(), free, dir, []string{"f"}, AccessChange{Owner: "no-such", Admin: true}, ""), "no user named no-such")
	wantErr(t, m.ChangeAccess(t.Context(), free, dir, []string{"gone"}, one, ""), "No such file")

	pass := at("pass", "")
	state(pass, SudoPassword)
	refused(pass, "", errSudoPassword)
	refused(pass, "wrong", errSudoWrong)
	works(pass, pw)
	// The password that worked is not kept for the next time.
	refused(pass, "", errSudoPassword)
	wantErr(t, m.ChangeAccess(t.Context(), pass, dir, []string{"f"}, one, "a\nb"), "line break")

	signedInWith := at("odd", pw)
	state(signedInWith, SudoReady)
	works(signedInWith, "")

	none := at("none", "")
	state(none, SudoPassword)
	refused(none, pw, errSudoDenied)
	state(at("none", pw), SudoDenied)

	sudo, err := exec.LookPath("sudo")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(sudo, sudo+".gone"); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Rename(sudo+".gone", sudo) }()
	state(free, SudoMissing)
	refused(free, "", errSudoMissing)
}
