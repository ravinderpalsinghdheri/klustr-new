package servers

import (
	"context"
	"strings"
)

type Package struct {
	Name      string `json:"name"`
	Current   string `json:"current"`
	Available string `json:"available"`
	Security  bool   `json:"security"`
}

type Updates struct {
	// Manager is the package manager found, empty when there is none to ask.
	Manager        string    `json:"manager"`
	Packages       []Package `json:"packages"`
	RebootRequired bool      `json:"rebootRequired"`
	CheckedAt      string    `json:"checkedAt"`
	// Note says why the package index could not be refreshed first.
	Note string `json:"note"`
}

const linuxUpdates = `export LC_ALL=C PATH="$PATH:/usr/sbin:/sbin"
[ -f /var/run/reboot-required ] && echo "reboot yes"
if command -v apt >/dev/null 2>&1; then echo "pm apt"; apt list --upgradable 2>/dev/null | sed 's/^/apt /'
elif command -v dnf >/dev/null 2>&1; then echo "pm dnf"; dnf -q check-update 2>/dev/null | sed '/^Obsoleting/,$d; s/^/rpm /'
elif command -v yum >/dev/null 2>&1; then echo "pm yum"; yum -q check-update 2>/dev/null | sed '/^Obsoleting/,$d; s/^/rpm /'
elif command -v zypper >/dev/null 2>&1; then echo "pm zypper"; zypper -q --non-interactive list-updates 2>/dev/null | sed 's/^/zyp /'
elif command -v apk >/dev/null 2>&1; then echo "pm apk"; apk version -l '<' 2>/dev/null | tail -n +2 | sed 's/^/apk /'
elif command -v pacman >/dev/null 2>&1; then echo "pm pacman"; pacman -Qu 2>/dev/null | sed 's/^/pac /'
fi
exit 0`

const windowsUpdates = `$ErrorActionPreference='Stop'
"pm windows"
if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') { "reboot yes" }
$r=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher().Search('IsInstalled=0 and IsHidden=0')
foreach ($u in $r.Updates) { "win $([int][bool]$u.MsrcSeverity)|$($u.Title)" }
`

// refreshIndex only downloads package lists. dnf, yum and zypper do that on
// their own; pacman must not, since -Sy without an upgrade breaks later installs.
const refreshIndex = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive PATH="$PATH:/usr/sbin:/sbin"
if command -v apt-get >/dev/null 2>&1; then apt-get -q update
elif command -v apk >/dev/null 2>&1; then apk update
fi`

// installUpdates never removes packages or switches the release.
const installUpdates = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l PATH="$PATH:/usr/sbin:/sbin"
if command -v apt-get >/dev/null 2>&1; then
apt-get -q update && apt-get -q -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade
elif command -v dnf >/dev/null 2>&1; then dnf -y upgrade
elif command -v yum >/dev/null 2>&1; then yum -y update
elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive update
elif command -v apk >/dev/null 2>&1; then apk update && apk upgrade
elif command -v pacman >/dev/null 2>&1; then pacman -Syu --noconfirm
else echo "no supported package manager found" >&2; exit 1; fi`

// survivesDisconnect runs script with its output going to a file that is
// followed, so a lost connection stops the follower and not the script. A
// package manager killed halfway leaves the system half configured.
func survivesDisconnect(script string) string {
	return `f=$(mktemp) || exit 1
trap '' HUP
sh -c ` + shellQuote(script) + ` >"$f" 2>&1 &
p=$!
tail -n +1 -f "$f" &
t=$!
wait $p; r=$?
sleep 1; kill $t 2>/dev/null
rm -f "$f"
exit $r`
}

// CheckUpdates lists the packages with an update. refresh downloads the
// package lists first where that is a separate step that needs root.
func (m *Manager) CheckUpdates(ctx context.Context, id string, refresh bool) (Updates, error) {
	empty := Updates{Packages: []Package{}}
	s, err := m.server(id)
	if err != nil {
		return empty, err
	}
	ctx, cancel := context.WithTimeout(ctx, updatesTimeout)
	defer cancel()
	note := ""
	if refresh && m.assertWritable() == nil {
		_, platform, err := m.connect(ctx, s)
		if err != nil {
			return empty, err
		}
		if platform == platformLinux {
			res, err := m.run(ctx, s, scripts{linux: refreshIndex}.elevated(s, m.secret(id)))
			if err != nil {
				return empty, err
			}
			if err := commandProblem(res); err != nil {
				note = "The package lists were not refreshed: " + err.Error()
			}
		}
	}
	res, err := m.run(ctx, s, scripts{linux: linuxUpdates, windows: windowsUpdates}.build)
	if err == nil && res.exit != 0 {
		err = res.problem()
	}
	if err != nil {
		return empty, err
	}
	updates := parseUpdates(res.stdout)
	updates.Note = note
	return updates, nil
}

func parseUpdates(out string) Updates {
	u := Updates{Packages: []Package{}, CheckedAt: now()}
	add := func(p Package) { u.Packages = append(u.Packages, p) }
	for line := range strings.Lines(out) {
		key, rest, _ := strings.Cut(strings.TrimSpace(line), " ")
		f := strings.Fields(rest)
		switch key {
		case "pm":
			u.Manager = strings.TrimSpace(rest)
		case "reboot":
			u.RebootRequired = true
		case "apt":
			// openssl/noble-updates,noble-security 3.0.2 amd64 [upgradable from: 3.0.1]
			name, suites, ok := strings.Cut(rest, "/")
			if !ok || len(f) < 3 {
				continue
			}
			suite, _, _ := strings.Cut(suites, " ")
			current := ""
			if _, from, ok := strings.Cut(rest, "from: "); ok {
				current = strings.TrimSuffix(from, "]")
			}
			add(Package{Name: name, Current: current, Available: f[1], Security: strings.Contains(suite, "-security")})
		case "rpm":
			// openssl.x86_64  1:3.0.7-2.el9  baseos
			if len(f) == 3 && strings.Contains(f[0], ".") {
				add(Package{Name: f[0][:strings.LastIndex(f[0], ".")], Available: f[1]})
			}
		case "zyp":
			// v | repository | name | current | available | arch
			c := strings.Split(rest, "|")
			if len(c) == 6 && strings.TrimSpace(c[0]) == "v" {
				add(Package{Name: strings.TrimSpace(c[2]), Current: strings.TrimSpace(c[3]), Available: strings.TrimSpace(c[4])})
			}
		case "apk":
			// busybox-1.36.1-r1 < 1.36.1-r5
			if len(f) == 3 {
				name, version := splitAPK(f[0])
				add(Package{Name: name, Current: version, Available: f[2]})
			}
		case "pac":
			// linux 6.9.1-1 -> 6.9.2-1
			if len(f) >= 4 {
				add(Package{Name: f[0], Current: f[1], Available: f[3]})
			}
		case "win":
			if security, title, ok := strings.Cut(rest, "|"); ok {
				add(Package{Name: title, Security: security == "1"})
			}
		}
	}
	return u
}

// splitAPK splits name-version-rN: the version is the last two dashed parts.
func splitAPK(s string) (name, version string) {
	i := strings.LastIndex(s, "-")
	if i > 0 {
		i = strings.LastIndex(s[:i], "-")
	}
	if i <= 0 {
		return s, ""
	}
	return s[:i], s[i+1:]
}
