package servers

import (
	"context"
	"errors"
	"net/netip"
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

// Status is one reading of a server. Percentages are -1 when unknown.
type Status struct {
	State   string `json:"state"`
	Problem string `json:"problem"`
	// Needs is NeedsPassword or NeedsPassphrase when typing one would help.
	Needs string `json:"needs"`
	// HostKey is the key to confirm, or the one in use while online.
	HostKey       HostKey `json:"hostKey"`
	Platform      string  `json:"platform"`
	OS            string  `json:"os"`
	Kernel        string  `json:"kernel"`
	Hostname      string  `json:"hostname"`
	UptimeSeconds int64   `json:"uptimeSeconds"`
	CPUs          int     `json:"cpus"`
	CPUPercent    int     `json:"cpuPercent"`
	MemPercent    int     `json:"memPercent"`
	MemTotalBytes int64   `json:"memTotalBytes"`
	MemUsedBytes  int64   `json:"memUsedBytes"`
	// Load1, Load5 and Load15 are the load averages, -1 on Windows, which has none.
	Load1  float64 `json:"load1"`
	Load5  float64 `json:"load5"`
	Load15 float64 `json:"load15"`
	// DiskReadBps and DiskWriteBps are bytes per second on all disks, -1 when
	// unknown.
	DiskReadBps  int64     `json:"diskReadBps"`
	DiskWriteBps int64     `json:"diskWriteBps"`
	Disks        []Disk    `json:"disks"`
	Failed       []string  `json:"failed"`
	Services     []Service `json:"services"`
	CheckedAt    string    `json:"checkedAt"`
	// LastConnectedAt is the last sign-in, "" when there was none.
	LastConnectedAt string `json:"lastConnectedAt"`
	// ConnectedFrom is the address the server sees this connection come from,
	// past any NAT, VPN or jump host. "" when the server does not tell.
	ConnectedFrom string `json:"connectedFrom"`
	// LANIP is this computer's own IPv4 address on its Ethernet or Wi-Fi
	// network, "" when it has none.
	LANIP string `json:"lanIP"`
	// PackageState changes whenever apt or dpkg did something, or the server
	// restarted, so updates are listed again only then. "" without apt.
	PackageState string `json:"packageState"`
	// MachineID tells whether two entries of the list are one machine. It
	// changes when the machine restarts. "" when the server does not tell.
	MachineID string `json:"machineId"`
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
		Load1: -1, Load5: -1, Load15: -1, DiskReadBps: -1, DiskWriteBps: -1,
		Disks: []Disk{}, Failed: []string{}, Services: []Service{}, CheckedAt: now(),
	}
}

// Check reads a server's metrics. A failure is part of the returned status.
// retry also tries again after a refused sign-in, which is otherwise left
// alone until the user changes something.
func (m *Manager) Check(ctx context.Context, id string, retry bool) (Status, error) {
	if !retry {
		if err := m.checks.enter(ctx); err != nil {
			return blankStatus(StateOffline), err
		}
		defer m.checks.leave()
	}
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
		// Still a background call for signing back in, but one the user asked
		// for, as the connection history says.
		ctx = context.WithValue(ctx, userAsked{}, true)
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, background{}, true), probeTimeout)
	defer cancel()
	if out, _ := m.conn(id).isLoggedOut(); out {
		return m.loggedOutStatus(ctx, s), nil
	}
	c := m.conn(id)
	var plan probePlan
	res, err := m.run(ctx, s, func(platform string) (string, string, error) {
		c.mu.Lock()
		plan = planProbe(c.client, c.last, time.Now())
		c.last = plan.last
		c.mu.Unlock()
		return scripts{linux: plan.script(), windows: windowsProbe}.build(platform)
	})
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
	status, samples := parseReading(res.stdout)
	plan.complete(&status, samples)
	if plan.disks {
		m.readNetworkDisks(ctx, s, &status)
	}
	c.keep(plan, status, samples, time.Now())
	c.mu.Lock()
	status.Platform = c.platform
	status.HostKey = HostKey{Fingerprint: c.fingerprint}
	c.mu.Unlock()
	if m.metrics != nil {
		m.metrics.add(id, metricsOf(status), time.Now())
	}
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

func parseReading(out string) (Status, []counters) {
	st := blankStatus(StateOnline)
	var samples []counters
	var bootID string
	mem := map[string]int64{}
	disks := diskList{}
	for line := range strings.Lines(out) {
		key, rest, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		rest = strings.TrimSpace(rest)
		f := strings.Fields(rest)
		switch key {
		case "sample":
			if s, ok := parseSample(f); ok {
				samples = append(samples, s)
				st.UptimeSeconds = int64(s.uptime)
			}
		case "load":
			if len(f) == 3 {
				st.Load1, st.Load5, st.Load15 = parseFloat(f[0]), parseFloat(f[1]), parseFloat(f[2])
			}
		case "boot":
			bootID = rest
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
		case "packages":
			st.PackageState = rest
		case "disk", "dferr", "netmount", "diskb":
			disks.read(key, rest)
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
	st.Disks = disks.sorted()
	// Containers of one computer share its boot ID, but not its name.
	if bootID != "" && st.Hostname != "" {
		st.MachineID = bootID + "/" + st.Hostname
	}
	return st, samples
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
