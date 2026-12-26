package servers

import (
	"os/exec"
	"strings"
	"testing"
)

func TestAptUpdates(t *testing.T) {
	if _, err := exec.LookPath("dpkg"); err != nil {
		t.Skip("compares versions with dpkg")
	}
	ts := newTestServer(t)
	m, id := connected(t, ts)
	lists := func(files string) {
		ts.stub(t, "ls", `case "$*" in */apt/lists*) echo "`+files+`" ;; esac`)
	}
	lists("host_dists_noble_main_binary-amd64_Packages.lz4")
	ts.stub(t, "apt", `cat <<'X'
Listing...
openssl/noble-updates,noble-security 3.0.2 amd64 [upgradable from: 3.0.1]
systemd/noble-updates 255.4-9 amd64 [upgradable from: 255.4-1]
curl/noble-updates 8.5.0-3 amd64 [upgradable from: 8.5.0-2]
vim/noble-updates 9.2 amd64 [upgradable from: 9.1]
vim/noble-updates 9.2 i386 [upgradable from: 9.1]
X`)
	// systemd has a security fix newer than what is installed; curl has the fix.
	ts.stub(t, "apt-cache", `cat <<'X'
   systemd | 255.4-9 | http://archive.ubuntu.com/ubuntu noble-updates/main amd64 Packages
   systemd | 255.4-5 | http://security.ubuntu.com/ubuntu noble-security/main amd64 Packages
      curl | 8.5.0-2 | http://security.debian.org/debian-security noble-security/main amd64 Packages
       vim | 9.2 | http://security.debian.org/debian-security noble-updates/main amd64 Packages
X`)
	ts.stub(t, "dpkg-query", `case "$*" in *systemd*) echo 255.4-1 ;; *curl*) echo 8.5.0-2 ;; *vim*) echo 9.1 ;; esac`)

	u, err := m.CheckUpdates(t.Context(), id, false)
	if err != nil {
		t.Fatal(err)
	}
	security := []string{}
	for _, p := range u.Packages {
		if p.Security {
			security = append(security, p.Name)
		}
	}
	if u.Manager != "apt" || len(u.Packages) != 4 || strings.Join(security, ",") != "openssl,systemd" {
		t.Errorf("updates = %+v", u)
	}

	ts.stub(t, "apt", `echo "Listing..."`)
	if u, err := m.CheckUpdates(t.Context(), id, false); err != nil || len(u.Packages) != 0 {
		t.Errorf("nothing pending = %+v, %v", u, err)
	}
	ts.stub(t, "apt", `echo "E: The package cache is broken" >&2; exit 100`)
	if _, err := m.CheckUpdates(t.Context(), id, false); err == nil || !strings.Contains(err.Error(), "cache is broken") {
		t.Errorf("a failing apt gave %v", err)
	}
	lists("partial")
	if _, err := m.CheckUpdates(t.Context(), id, false); err == nil || !strings.Contains(err.Error(), "no package lists") {
		t.Errorf("missing package lists gave %v", err)
	}
}
