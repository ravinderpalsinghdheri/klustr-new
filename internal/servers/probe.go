package servers

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	StateOnline         = "online"
	StateOffline        = "offline"
	StateDisconnected   = "disconnected"
	StateAuth           = "auth"
	StateHostKey        = "hostkey"
	StateHostKeyChanged = "hostkey-changed"

	probeTimeout   = 40 * time.Second
	servicesWait   = 40 * time.Second
	updatesTimeout = 3 * time.Minute
)

type Disk struct {
	Mount      string `json:"mount"`
	TotalBytes int64  `json:"totalBytes"`
	UsedBytes  int64  `json:"usedBytes"`
	// AvailBytes leaves out what the filesystem reserves for root.
	AvailBytes int64 `json:"availBytes"`
	Percent    int   `json:"percent"`
}

// Status is one reading of a server. Percentages are -1 when unknown.
type Status struct {
	State   string `json:"state"`
	Problem string `json:"problem"`
	// Needs is NeedsPassword or NeedsPassphrase when typing one would help.
	Needs string `json:"needs"`
	// HostKey is the key to confirm, or the one in use while online.
	HostKey       HostKey   `json:"hostKey"`
	Platform      string    `json:"platform"`
	OS            string    `json:"os"`
	Kernel        string    `json:"kernel"`
	Hostname      string    `json:"hostname"`
	UptimeSeconds int64     `json:"uptimeSeconds"`
	CPUs          int       `json:"cpus"`
	CPUPercent    int       `json:"cpuPercent"`
	MemPercent    int       `json:"memPercent"`
	MemTotalBytes int64     `json:"memTotalBytes"`
	MemUsedBytes  int64     `json:"memUsedBytes"`
	Disks         []Disk    `json:"disks"`
	Failed        []string  `json:"failed"`
	Services      []Service `json:"services"`
	CheckedAt     string    `json:"checkedAt"`
	// LastConnectedAt is the last sign-in, "" when there was none.
	LastConnectedAt string `json:"lastConnectedAt"`
	// ConnectedFrom is the address the server sees this connection come from,
	// past any NAT, VPN or jump host. "" when the server does not tell.
	ConnectedFrom string `json:"connectedFrom"`
	// LANIP is this computer's own IPv4 address on its Ethernet or Wi-Fi
	// network, "" when it has none.
	LANIP string `json:"lanIP"`
}

const (
	ServiceRunning  = "running"
	ServiceExited   = "exited"
	ServiceStopped  = "stopped"
	ServiceFailed   = "failed"
	ServiceChanging = "changing"
)

type Service struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	State       string `json:"state"`
	StartMode   string `json:"startMode"`
}

// notableServices are the ones worth a line next to a server's metrics when
// they are installed. The Services view lists everything.
var notableServices = []string{
	"kubelet", "containerd", "docker", "crio", "k3s", "k3s-agent", "etcd", "node-exporter", "node_exporter",
	"prometheus-node-exporter", "nginx", "apache2", "httpd", "haproxy", "postgresql", "mysql", "mariadb",
	"redis-server", "mongod", "ssh", "sshd",
}

var linuxProbe = `export LC_ALL=C PATH="$PATH:/usr/sbin:/sbin"
[ -r /proc/stat ] || { echo "/proc is not readable" >&2; exit 1; }
cpu() { awk '/^cpu /{t=0; for(n=2;n<=9;n++)t+=$n; print t, $5+$6}' /proc/stat; }
a=$(cpu); sleep 0.5 2>/dev/null || sleep 1; b=$(cpu)
echo "cpu $a $b"
echo "cpus $(grep -c ^processor /proc/cpuinfo)"
awk '/^(MemTotal|MemAvailable|MemFree|Buffers|Cached):/{print "mem", $1, $2}' /proc/meminfo
echo "uptime $(cut -d. -f1 /proc/uptime)"
echo "kernel $(uname -sr)"
echo "host $(uname -n)"
echo "client ${SSH_CONNECTION:-$SSH_CLIENT}"
(. /etc/os-release 2>/dev/null; echo "os ${PRETTY_NAME:-Linux}")
d=$(df -PTkl 2>/dev/null); [ -n "$d" ] || d=$(df -PTk 2>/dev/null)
echo "$d" | tail -n +2 | sed 's/^/disk /'
if command -v systemctl >/dev/null 2>&1; then
systemctl list-units --type=service --state=failed --plain --no-legend --no-pager 2>/dev/null | awk '{print "failed", $1}'
systemctl list-units --type=service --all --plain --no-legend --no-pager ` + linuxNotable() + ` 2>/dev/null | sed 's/^/svc /'
fi
exit 0`

func linuxNotable() string {
	units := make([]string, len(notableServices))
	for i, name := range notableServices {
		units[i] = name + ".service"
	}
	return strings.Join(units, " ")
}

var windowsProbe = `$ErrorActionPreference='Stop'
$o=Get-CimInstance Win32_OperatingSystem
$c=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
"cpupct $([int]$c)"
"cpus $([Environment]::ProcessorCount)"
"memkb $($o.TotalVisibleMemorySize) $($o.FreePhysicalMemory)"
"uptime $([int64]((Get-Date) - $o.LastBootUpTime).TotalSeconds)"
"kernel Windows $($o.Version)"
"host $env:COMPUTERNAME"
"client $env:SSH_CONNECTION"
"os $($o.Caption)"
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object Size | ForEach-Object { "diskb $($_.DeviceID) $($_.Size) $($_.FreeSpace)" }
Get-CimInstance Win32_Service -Filter "StartMode='Auto' AND State='Stopped' AND ExitCode<>0 AND ExitCode<>1077" | ForEach-Object { "failed $($_.Name)" }
Get-Service -Name '` + strings.Join(notableServices, "','") + `' -ErrorAction SilentlyContinue | ForEach-Object { "winsvc $($_.Name)|$($_.Status)||$($_.DisplayName)" }
`

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func blankStatus(state string) Status {
	return Status{
		State: state, CPUPercent: -1, MemPercent: -1,
		Disks: []Disk{}, Failed: []string{}, Services: []Service{}, CheckedAt: now(),
	}
}

// Check reads a server's metrics. A failure is part of the returned status.
// retry also tries again after a refused sign-in, which is otherwise left
// alone until the user changes something.
func (m *Manager) Check(ctx context.Context, id string, retry bool) (Status, error) {
	status, err := m.check(ctx, id, retry)
	status.LastConnectedAt = m.lastConnected(id)
	if s, err := m.server(id); err == nil {
		status.LANIP = m.lanIP(s)
	}
	return status, err
}

func (m *Manager) check(ctx context.Context, id string, retry bool) (Status, error) {
	s, err := m.server(id)
	if err != nil {
		return blankStatus(StateOffline), err
	}
	if retry {
		m.conn(id).unblock()
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, background{}, true), probeTimeout)
	defer cancel()
	if out, _ := m.conn(id).isLoggedOut(); out {
		return m.loggedOutStatus(ctx, s), nil
	}
	res, err := m.run(ctx, s, scripts{linux: linuxProbe, windows: windowsProbe}.build)
	if err == nil && res.exit != 0 {
		err = res.problem()
	}
	// The user may have logged out while the metrics were being read.
	if out, _ := m.conn(id).isLoggedOut(); out {
		return m.loggedOutStatus(ctx, s), nil
	}
	if err != nil {
		status := blankStatus(StateOffline)
		status.Problem = err.Error()
		var fatal *connectError
		if errors.As(err, &fatal) {
			// Not signed in is not the same as not there.
			if err := reachable(ctx, s); err != nil {
				status.Problem = err.Error()
				return status, nil
			}
			status.State, status.Needs, status.HostKey = fatal.state, fatal.needs, fatal.hostKey
		} else if platform, ok := m.livePlatform(id); ok {
			// Signed in, but the metrics could not be read.
			status.State, status.Platform = StateOnline, platform
		}
		return status, nil
	}
	status := parseProbe(res.stdout)
	c := m.conn(id)
	c.mu.Lock()
	status.Platform = c.platform
	status.HostKey = HostKey{Fingerprint: c.fingerprint}
	c.mu.Unlock()
	return status, nil
}

// loggedOutStatus leaves a server the user logged out of alone while it is up.
// Once it has been away, the next check signs in again.
func (m *Manager) loggedOutStatus(ctx context.Context, s Server) Status {
	status := blankStatus(StateDisconnected)
	status.Problem = "Logged out"
	if _, held := m.conn(s.ID).isLoggedOut(); held {
		status.Problem = "Disconnected"
		return status
	}
	if err := reachable(ctx, s); err != nil && ctx.Err() == nil {
		status.State, status.Problem = StateOffline, err.Error()
		m.conn(s.ID).unblock()
	}
	return status
}

func (m *Manager) livePlatform(id string) (string, bool) {
	c := m.conn(id)
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.platform, c.client != nil
}

func atoi64(s string) int64 {
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

func percent(part, whole int64) int {
	if whole <= 0 {
		return -1
	}
	return int(min(100, max(0, (part*100+whole/2)/whole)))
}

// pseudoFilesystems hold no data of their own, or are full by design.
var pseudoFilesystems = []string{
	"tmpfs", "devtmpfs", "squashfs", "efivarfs", "iso9660", "udf", "ramfs", "erofs", "autofs", "nsfs", "fuse.snapfuse", "fuse.lxcfs",
}

func parseProbe(out string) Status {
	st := blankStatus(StateOnline)
	mem := map[string]int64{}
	devices := map[string]bool{}
	for line := range strings.Lines(out) {
		key, rest, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		rest = strings.TrimSpace(rest)
		f := strings.Fields(rest)
		switch key {
		case "cpu":
			if len(f) == 4 {
				if total := atoi64(f[2]) - atoi64(f[0]); total > 0 {
					st.CPUPercent = percent(total-(atoi64(f[3])-atoi64(f[1])), total)
				}
			}
		case "cpupct":
			st.CPUPercent = int(min(100, max(0, atoi64(rest))))
		case "cpus":
			st.CPUs = int(atoi64(rest))
		case "mem":
			if len(f) == 2 {
				mem[strings.TrimSuffix(f[0], ":")] = atoi64(f[1]) << 10
			}
		case "memkb":
			if len(f) == 2 {
				mem["MemTotal"], mem["MemAvailable"] = atoi64(f[0])<<10, atoi64(f[1])<<10
			}
		case "uptime":
			st.UptimeSeconds = atoi64(rest)
		case "kernel":
			st.Kernel = rest
		case "host":
			st.Hostname = rest
		case "client":
			st.ConnectedFrom = clientAddress(rest)
		case "os":
			st.OS = rest
		case "disk":
			// device type blocks used available capacity mount, which may
			// hold spaces.
			if len(f) < 7 || slices.Contains(pseudoFilesystems, f[1]) {
				continue
			}
			mount := strings.Join(f[6:], " ")
			// Containers mount overlays; as the root it is the real disk.
			if f[1] == "overlay" && mount != "/" {
				continue
			}
			if atoi64(f[2]) == 0 || devices[f[0]] {
				continue
			}
			devices[f[0]] = true
			st.Disks = append(st.Disks, Disk{
				Mount: mount, TotalBytes: atoi64(f[2]) << 10, UsedBytes: atoi64(f[3]) << 10, AvailBytes: atoi64(f[4]) << 10,
				Percent: int(atoi64(strings.TrimSuffix(f[5], "%"))),
			})
		case "diskb":
			if len(f) == 3 {
				total := atoi64(f[1])
				free := atoi64(f[2])
				used := total - free
				st.Disks = append(st.Disks, Disk{Mount: f[0], TotalBytes: total, UsedBytes: used, AvailBytes: free, Percent: percent(used, total)})
			}
		case "failed":
			st.Failed = append(st.Failed, strings.TrimSuffix(rest, ".service"))
		case "svc":
			if s, ok := parseUnit(rest); ok {
				st.Services = append(st.Services, s)
			}
		case "winsvc":
			if s, ok := parseWindowsService(rest); ok {
				st.Services = append(st.Services, s)
			}
		}
	}
	if total := mem["MemTotal"]; total > 0 {
		available, ok := mem["MemAvailable"]
		if !ok {
			available = mem["MemFree"] + mem["Buffers"] + mem["Cached"]
		}
		st.MemTotalBytes, st.MemUsedBytes = total, total-available
		st.MemPercent = percent(st.MemUsedBytes, total)
	}
	slices.SortStableFunc(st.Disks, func(a, b Disk) int { return b.Percent - a.Percent })
	return st
}

// clientAddress reads the source address from SSH_CONNECTION, "client-ip
// client-port server-ip server-port", or from SSH_CLIENT, which starts the same.
func clientAddress(connection string) string {
	first, _, _ := strings.Cut(connection, " ")
	addr, err := netip.ParseAddr(first)
	if err != nil {
		return ""
	}
	// A server listening on IPv6 reports IPv4 clients as ::ffff:a.b.c.d.
	return addr.Unmap().String()
}

// parseUnit reads one line of systemctl list-units --plain.
func parseUnit(line string) (Service, bool) {
	f := strings.Fields(line)
	if len(f) < 4 || f[1] == "not-found" || !strings.HasSuffix(f[0], ".service") {
		return Service{}, false
	}
	s := Service{Name: strings.TrimSuffix(f[0], ".service"), Description: strings.Join(f[4:], " ")}
	switch {
	case f[2] == "failed":
		s.State = ServiceFailed
	case f[2] == "active" && f[3] == "exited":
		s.State = ServiceExited
	case f[2] == "active":
		s.State = ServiceRunning
	case f[2] == "inactive":
		s.State = ServiceStopped
	default:
		s.State = ServiceChanging
	}
	return s, true
}

// parseWindowsService reads name|status|start mode|display name.
func parseWindowsService(line string) (Service, bool) {
	f := strings.SplitN(line, "|", 4)
	if len(f) != 4 || f[0] == "" {
		return Service{}, false
	}
	s := Service{Name: f[0], StartMode: strings.ToLower(f[2]), Description: f[3]}
	switch f[1] {
	case "Running":
		s.State = ServiceRunning
	case "Stopped":
		s.State = ServiceStopped
	default:
		s.State = ServiceChanging
	}
	return s, true
}
