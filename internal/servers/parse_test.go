package servers

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// probed is a first reading of the output.
func probed(out string) Status {
	st, samples := parseReading(out)
	probePlan{}.complete(&st, samples)
	return st
}

func TestParseProbe(t *testing.T) {
	st := probed(`sample 3590 1000 800 100 200
load 0.50 1.25 2.00
sample 3600.50 1100 850 120 200
boot b1
host web
cpus 4
mem MemTotal: 1000
mem MemFree: 100
mem MemAvailable: 310
os Ubuntu 24.04 LTS
disk /dev/sda1 ext4 1000 370 630 37% /
disk /dev/sda1 ext4 1000 370 630 37% /var/snap
disk tmpfs tmpfs 100 100 0 100% /run
disk /dev/loop0 squashfs 100 100 0 100% /snap/core
disk overlay overlay 1000 370 630 37% /var/lib/docker/x
disk /dev/sdb1 xfs 1000 880 120 88% /srv/my data
failed backup.service
svc kubelet.service loaded active running kubelet: The Kubernetes Node Agent
svc docker.service not-found inactive dead docker.service
svc node-exporter.service loaded inactive dead Exporter
`)
	if st.CPUPercent != 50 || st.MemPercent != 69 || st.CPUs != 4 || st.OS != "Ubuntu 24.04 LTS" {
		t.Errorf("status = %+v", st)
	}
	if st.UptimeSeconds != 3600 || st.Load5 != 1.25 || st.MachineID != "b1/web" || st.DiskReadBps != 975 || st.DiskWriteBps != 0 {
		t.Errorf("status = %+v", st)
	}
	if len(st.Disks) != 2 || st.Disks[0].Mount != "/" || st.Disks[1].Mount != "/srv/my data" || st.Disks[1].Percent != 88 || st.Disks[1].AvailBytes != 120<<10 {
		t.Errorf("disks = %+v", st.Disks)
	}
	if len(st.Services) != 2 || st.Services[1].State != ServiceStopped || st.Failed[0] != "backup" {
		t.Errorf("services = %+v, failed = %v", st.Services, st.Failed)
	}

	st = probed("cpupct 12\r\ncpus 8\r\nmemkb 1000 250\r\nuptime 60\r\nos Microsoft Windows Server 2022 Standard\r\ndiskb C: 1000 100\r\nfailed Spooler\r\nwinsvc sshd|Running||OpenSSH SSH Server\r\n")
	if st.CPUPercent != 12 || st.MemPercent != 75 || st.Disks[0].Percent != 90 || st.Disks[0].AvailBytes != 100 || st.Services[0].State != ServiceRunning || st.Failed[0] != "Spooler" {
		t.Errorf("windows status = %+v", st)
	}

	// Nil slices would reach the frontend as null.
	for _, v := range []any{probed(""), parseUpdates(""), parseServices("")} {
		if raw, _ := json.Marshal(v); strings.Contains(string(raw), "null") {
			t.Errorf("null in %s", raw)
		}
	}
}

func TestClientAddress(t *testing.T) {
	for in, want := range map[string]string{
		"client 203.0.113.7 51234 10.0.0.5 22\n":               "203.0.113.7",
		"client 203.0.113.7 51234 22\r\n":                      "203.0.113.7",
		"client ::ffff:203.0.113.7 51234 ::ffff:10.0.0.5 22\n": "203.0.113.7",
		"client 2001:db8::7 51234 2001:db8::1 22\n":            "2001:db8::7",
		"client fe80::7%eth0 51234 fe80::1%eth0 22\n":          "fe80::7%eth0",
		"client \n":                          "",
		"client UNKNOWN 65535 10.0.0.5 22\n": "",
		"host web\n":                         "",
	} {
		if got := probed(in).ConnectedFrom; got != want {
			t.Errorf("%q: connected from %q, want %q", in, got, want)
		}
	}
}

func TestParseServices(t *testing.T) {
	got := parseServices(`unit ssh.service loaded active running OpenBSD Secure Shell server
unit apparmor.service loaded active exited Load AppArmor profiles
unit gone.service not-found inactive dead gone.service
file ssh.service enabled enabled
file nfs.service disabled enabled
file getty@.service enabled enabled
file dbus.service static -
`)
	if len(got) != 3 || got[0].State != ServiceExited || got[1].Name != "nfs" || got[1].State != ServiceStopped || got[2].StartMode != "enabled" {
		t.Errorf("services = %+v", got)
	}
	got = parseServices("Spooler|Stopped|Auto|Print Spooler\r\n")
	if len(got) != 1 || got[0].StartMode != "auto" || got[0].Description != "Print Spooler" {
		t.Errorf("windows services = %+v", got)
	}
}

func TestParseUpdates(t *testing.T) {
	for name, tc := range map[string]struct {
		out  string
		want Package
	}{
		"apt": {"pm apt\napt Listing...\napt openssl/noble-updates,noble-security 3.0.2 amd64 [upgradable from: 3.0.1]\n",
			Package{Name: "openssl", Current: "3.0.1", Available: "3.0.2", Security: true}},
		"dnf": {"pm dnf\nrpm \nrpm python3.11.x86_64   3.11.9-1.el9   appstream\n", Package{Name: "python3.11", Available: "3.11.9-1.el9"}},
		"zypper": {"pm zypper\nzyp S | Repository | Name | Current Version | Available Version | Arch\nzyp --+--\nzyp v | main | vim | 9.0 | 9.1 | x86_64\n",
			Package{Name: "vim", Current: "9.0", Available: "9.1"}},
		"apk":     {"pm apk\napk ca-certificates-20230506-r0 < 20240226-r0\n", Package{Name: "ca-certificates", Current: "20230506-r0", Available: "20240226-r0"}},
		"pacman":  {"pm pacman\npac linux 6.9.1-1 -> 6.9.2-1\n", Package{Name: "linux", Current: "6.9.1-1", Available: "6.9.2-1"}},
		"windows": {"pm windows\r\nwin 1|2026-12 Cumulative Update (KB1)\r\n", Package{Name: "2026-12 Cumulative Update (KB1)", Security: true}},
	} {
		if got := parseUpdates(tc.out); len(got.Packages) != 1 || got.Packages[0] != tc.want || got.Manager != name {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestPlatformFrom(t *testing.T) {
	for _, tc := range []struct {
		exit  int
		uname string
		want  string
	}{{0, "Linux\n", "linux"}, {0, "Darwin\n", "darwin"}, {1, "", "windows"}, {0, "MINGW64_NT-10.0", "windows"}} {
		if got := platformFrom(tc.exit, tc.uname); got != tc.want {
			t.Errorf("platformFrom(%d, %q) = %q", tc.exit, tc.uname, got)
		}
	}
	// cmd.exe takes no command longer than this.
	if n := len(powershellCommand()); n > 8000 {
		t.Errorf("the PowerShell command is %d characters", n)
	}
}

func TestStore(t *testing.T) {
	m := testManager(t)
	base := Server{Name: "db", Host: "db.lan", User: "me", Auth: AuthPassword, Tags: []string{" a ", "a", ""}}
	added, err := m.Add(base, "")
	if err != nil {
		t.Fatal(err)
	}
	if s := added; s.Port != 22 || len(s.Tags) != 1 || s.ID == "" {
		t.Errorf("saved %+v", s)
	}
	for name, s := range map[string]Server{
		"same name":    {Name: "DB", Host: "other", User: "me", Auth: AuthPassword},
		"same target":  {Name: "db2", Host: "DB.lan", User: "me", Auth: AuthPassword},
		"no host":      {Name: "x", User: "me", Auth: AuthPassword},
		"bad host":     {Host: "a b", User: "me", Auth: AuthPassword},
		"no user":      {Host: "x", Auth: AuthPassword},
		"no key":       {Host: "x", User: "me", Auth: AuthKey},
		"unknown auth": {Host: "x", User: "me", Auth: "other"},
		"bad port":     {Host: "x", User: "me", Auth: AuthPassword, Port: 70000},
	} {
		if _, err := m.Add(s, ""); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if _, err := m.SaveRunbook(Runbook{Name: "r", Script: "true"}); err != nil {
		t.Fatal(err)
	}
	again := newManagerAt(m.dir)
	if list, err := again.List(); err != nil || len(list) != 1 || list[0].Name != "db" || len(again.Runbooks()) != 1 {
		t.Errorf("after a restart: %+v, %v, %+v", list, err, again.Runbooks())
	}
	if err := again.Remove(added.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := newManagerAt(m.dir).List(); len(list) != 0 {
		t.Errorf("still saved: %+v", list)
	}

	path := filepath.Join(m.dir, "servers.json")
	if err := os.WriteFile(path, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	broken := newManagerAt(m.dir)
	if _, err := broken.Add(base, ""); err == nil {
		t.Error("a damaged file was overwritten")
	}
	if raw, _ := os.ReadFile(path); string(raw) != "{broken" {
		t.Errorf("file = %q", raw)
	}
}
