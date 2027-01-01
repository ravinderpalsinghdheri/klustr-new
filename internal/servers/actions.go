package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const actionTimeout = 2 * time.Minute

const linuxServices = `export LC_ALL=C
command -v systemctl >/dev/null 2>&1 || { echo "this server does not use systemd" >&2; exit 1; }
systemctl list-units --type=service --all --plain --no-legend --no-pager | sed 's/^/unit /'
systemctl list-unit-files --type=service --no-legend --no-pager | sed 's/^/file /'
exit 0`

const windowsServices = `Get-CimInstance Win32_Service | ForEach-Object { "$($_.Name)|$($_.State)|$($_.StartMode)|$($_.DisplayName)" }
`

func (m *Manager) Services(ctx context.Context, id string) ([]Service, error) {
	s, err := m.server(id)
	if err != nil {
		return []Service{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, servicesWait)
	defer cancel()
	res, err := m.run(ctx, s, scripts{linux: linuxServices, windows: windowsServices}.build)
	if err == nil && res.exit != 0 {
		err = res.problem()
	}
	if err != nil {
		return []Service{}, err
	}
	return parseServices(res.stdout), nil
}

func parseServices(out string) []Service {
	services := []Service{}
	index := map[string]int{}
	for line := range strings.Lines(out) {
		line = strings.TrimSpace(line)
		if rest, ok := strings.CutPrefix(line, "unit "); ok {
			if s, ok := parseUnit(rest); ok {
				index[s.Name] = len(services)
				services = append(services, s)
			}
			continue
		}
		if rest, ok := strings.CutPrefix(line, "file "); ok {
			f := strings.Fields(rest)
			if len(f) < 2 {
				continue
			}
			name := strings.TrimSuffix(f[0], ".service")
			if i, ok := index[name]; ok {
				services[i].StartMode = f[1]
			} else if (f[1] == "enabled" || f[1] == "disabled") && !strings.HasSuffix(name, "@") {
				// Installed but never loaded. Templates cannot run as they are.
				services = append(services, Service{Name: name, State: ServiceStopped, StartMode: f[1]})
			}
			continue
		}
		if s, ok := parseWindowsService(line); ok {
			services = append(services, s)
		}
	}
	slices.SortFunc(services, func(a, b Service) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	return services
}

// serviceName covers systemd unit names and Windows service names. A leading
// dash would read as an option.
var serviceName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.@:\\$ -]*$`)

func psQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

// ServiceAction starts, stops or restarts one service.
func (m *Manager) ServiceAction(ctx context.Context, id, name, action string) error {
	s, err := m.writable(id)
	if err != nil {
		return err
	}
	if !serviceName.MatchString(name) {
		return fmt.Errorf("%q is not a service name", name)
	}
	verbs := map[string]string{"start": "Start-Service", "stop": "Stop-Service -Force", "restart": "Restart-Service -Force"}
	verb, ok := verbs[action]
	if !ok {
		return fmt.Errorf("unknown service action %q", action)
	}
	defer m.conn(id).expire()
	return m.act(ctx, s, scripts{
		linux:   "systemctl " + action + " " + shellQuote(name+".service"),
		windows: verb + " -Name " + psQuote(name) + " -ErrorAction Stop\n",
	})
}

func (m *Manager) act(ctx context.Context, s Server, sc scripts) error {
	ctx, cancel := context.WithTimeout(ctx, actionTimeout)
	defer cancel()
	res, err := m.run(ctx, s, sc.elevated(s, m.secret(s.ID)))
	if err != nil {
		return err
	}
	return commandProblem(res)
}

func commandProblem(res result) error {
	if res.exit == 0 {
		return nil
	}
	if strings.Contains(res.stderr, needsSudoMark) {
		return errNeedsSudo
	}
	return res.problem()
}

// Power restarts a server or shuts it down.
func (m *Manager) Power(ctx context.Context, id string, restart bool) error {
	s, err := m.writable(id)
	if err != nil {
		return err
	}
	sc := scripts{linux: "systemctl poweroff 2>/dev/null || shutdown -h now", windows: "shutdown.exe /s /t 2\n"}
	if restart {
		sc = scripts{linux: "systemctl reboot 2>/dev/null || shutdown -r now", windows: "shutdown.exe /r /t 2\n"}
	}
	err = m.act(ctx, s, sc)
	// The server may be gone before it reports the command's result.
	var missing *ssh.ExitMissingError
	if errors.As(err, &missing) || errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

const maxLogLines = 2000

// Logs returns the newest log lines, of one service or of the whole server.
func (m *Manager) Logs(ctx context.Context, id, service string, lines int) (string, error) {
	s, err := m.server(id)
	if err != nil {
		return "", err
	}
	if service != "" && !serviceName.MatchString(service) {
		return "", fmt.Errorf("%q is not a service name", service)
	}
	lines = min(maxLogLines, max(1, lines))
	unit := ""
	windows := fmt.Sprintf("Get-WinEvent -LogName System -MaxEvents %d", lines)
	if service != "" {
		unit = " -u " + shellQuote(service+".service")
		windows = fmt.Sprintf("Get-WinEvent -LogName System,Application -MaxEvents %d | Where-Object { $_.ProviderName -eq %s -or $_.Message -like %s }",
			maxLogLines, psQuote(service), psQuote("*"+service+"*"))
	}
	journal := fmt.Sprintf("journalctl --no-pager -o short-iso -n %d%s", lines, unit)
	sc := scripts{
		// Without root a user sees only their own entries, so sudo comes
		// first where it asks for nothing.
		linux: fmt.Sprintf(`export LC_ALL=C
if command -v journalctl >/dev/null 2>&1; then
if [ "$(id -u)" != 0 ] && sudo -n true 2>/dev/null; then sudo -n %s; else %s; fi
elif [ -r /var/log/syslog ]; then tail -n %d /var/log/syslog
else tail -n %d /var/log/messages; fi`, journal, journal, lines, lines),
		windows: windows + ` | Sort-Object TimeCreated | ForEach-Object { "$($_.TimeCreated.ToString('s')) $($_.LevelDisplayName) $($_.ProviderName): $(($_.Message -split [char]10)[0])" }
`,
	}
	ctx, cancel := context.WithTimeout(ctx, servicesWait)
	defer cancel()
	res, err := m.run(ctx, s, sc.build)
	if err != nil {
		return "", err
	}
	if res.exit != 0 {
		return "", res.problem()
	}
	return res.stdout, nil
}
