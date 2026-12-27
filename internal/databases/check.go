package databases

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"slices"
	"strings"
	"time"
)

const (
	CheckOK      = "ok"
	CheckWarning = "warning"
	CheckFailed  = "failed"
	CheckSkipped = "skipped"
)

// Check is one step of a connection test.
type Check struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Text  string `json:"text"`
}

// What a test came to.
const (
	OutcomeOK          = "ok"
	OutcomeAuth        = "auth"
	OutcomeDNS         = "dns"
	OutcomeTLS         = "tls"
	OutcomeTimeout     = "timeout"
	OutcomeNetwork     = "network"
	OutcomePermissions = "permissions"
	OutcomeURI         = "uri"
	OutcomeFailed      = "failed"
)

type TestResult struct {
	Outcome string `json:"outcome"`
	// LatencyMS is a round trip to the database, nil when it was not measured.
	LatencyMS *float64 `json:"latencyMs"`
	Checks    []Check  `json:"checks"`
}

func outcomeOf(err error) string {
	var mongo mongoFailure
	var dns *net.DNSError
	var auth authError
	var timeout net.Error
	text := err.Error()
	switch {
	case errors.As(err, &mongo):
		return mongo.kind
	case errors.As(err, &auth):
		return OutcomeAuth
	case errors.As(err, &dns):
		return OutcomeDNS
	case strings.Contains(text, "x509:"), strings.Contains(text, "tls:"), strings.Contains(text, "TLS"):
		return OutcomeTLS
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &timeout) && timeout.Timeout(), strings.Contains(text, "in time"):
		return OutcomeTimeout
	case classify(err) != StateError:
		return OutcomeNetwork
	default:
		return OutcomeFailed
	}
}

// Test tries a database that need not be saved. Without a secret of its own it
// uses the one kept for the instance.
func (m *Manager) Test(ctx context.Context, in Instance, secret *string) (TestResult, error) {
	in, secret = takeAccount(in, secret)
	in, err := normalize(in)
	if err != nil {
		return TestResult{Checks: []Check{}}, err
	}
	password := ""
	if secret != nil {
		password = *secret
	} else {
		m.mu.Lock()
		password = m.secrets.memory[in.ID]
		m.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(ctx, in.atLeast(20*time.Second))
	defer cancel()
	host := make(chan []Check, 1)
	go func() { host <- m.testHost(ctx, in) }()

	res := TestResult{Outcome: OutcomeOK, Checks: []Check{}}
	dial := m.dialer(in)
	if in.Engine == MongoDB {
		m.testMongo(ctx, in, password, dial, &res)
	} else {
		started := time.Now()
		dialCtx, stop := context.WithTimeout(ctx, dialTimeout+7*time.Second)
		conn, err := dial(dialCtx, "tcp", in.address())
		stop()
		if err != nil {
			res.fail("Network", err, "Sign-in", "Version", "Monitoring permissions")
		} else {
			_ = conn.Close()
			res.LatencyMS = limit(float64(time.Since(started).Microseconds()) / 1000)
			res.ok("Network", fmt.Sprintf("Connected in %d ms.", time.Since(started).Milliseconds()))
			m.testDatabase(ctx, in, password, dial, &res)
		}
	}
	res.Checks = append(res.Checks, <-host...)
	return res, nil
}

func (r *TestResult) ok(name, text string) { r.Checks = append(r.Checks, Check{name, CheckOK, text}) }

func (r *TestResult) fail(name string, err error, skipped ...string) {
	r.Outcome = outcomeOf(err)
	r.Checks = append(r.Checks, Check{name, CheckFailed, clip(err.Error())})
	for _, s := range skipped {
		r.Checks = append(r.Checks, Check{s, CheckSkipped, ""})
	}
}

func (r *TestResult) permissions(checks []Check) {
	if slices.ContainsFunc(checks, func(c Check) bool { return c.State == CheckWarning }) {
		r.Outcome = OutcomePermissions
	}
	r.Checks = append(r.Checks, checks...)
}

func (r *TestResult) encryption(in Instance) {
	if !in.encrypted() && in.Route == RouteDirect && !loopback(in.Host) {
		r.Checks = append(r.Checks, Check{"Encryption", CheckWarning, "TLS is off, so what the database sends can be read on the way."})
	}
}

// testHost tries the source of the figures of the machine.
func (m *Manager) testHost(ctx context.Context, in Instance) []Check {
	result := func(state, text string) []Check { return []Check{{"CPU, RAM and disk", state, text}} }
	switch in.HostSource {
	case HostNone:
		if in.Route == RouteKubernetes {
			return result(CheckOK, "CPU and RAM come from the metrics API of the cluster, when it has one.")
		}
		if in.Engine == ClickHouse {
			return nil
		}
		return result(CheckSkipped, "No source is chosen, so these stay N/A.")
	case HostPrometheus:
		if _, err := prometheusHost(ctx, in.PrometheusURL, in.PrometheusInstance, map[string]float64{}); err != nil {
			return result(CheckFailed, clip(err.Error()))
		}
		return result(CheckOK, "Prometheus has figures for this machine.")
	}
	out, err := m.command(ctx, in, hostScript)
	if err != nil {
		return result(CheckFailed, clip(err.Error()))
	}
	return result(CheckOK, fmt.Sprintf("Read the machine. Mounted filesystems: %d.", len(parseHost(out, time.Now()).filesystems)))
}

func (m *Manager) testDatabase(ctx context.Context, in Instance, secret string, dial dialFunc, res *TestResult) {
	eng, err := newEngine(in, secret, dial)
	if err != nil {
		res.fail("Sign-in", err)
		return
	}
	defer eng.close()
	st := blankStatus("")
	r := &reading{Status: &st, counters: map[string]float64{}}
	if err := eng.collect(ctx, r); err != nil {
		name := "Sign-in"
		if classify(err) == StateError {
			name = "Reading metrics"
		}
		res.fail(name, err, "Version", "Monitoring permissions")
		return
	}
	res.ok("Sign-in", "The database accepted the account.")
	res.ok("Version", st.Version)
	if st.Replication.Kind != "" {
		res.ok("Cluster", st.Replication.Kind+", "+st.Replication.Role)
	}
	res.encryption(in)
	// Theirs can also warn of too many rights, or of a missing extension.
	res.Checks = append(res.Checks, eng.permissions(ctx)...)
}

// testMongo goes through DNS, TLS and the sign-in one by one, so that the
// result names what is wrong.
func (m *Manager) testMongo(ctx context.Context, in Instance, secret string, dial dialFunc, res *TestResult) {
	rest := []string{"Sign-in", "Version", "Deployment", "Monitoring permissions"}
	if in.URI != "" {
		u, err := parseMongoURI(in.URI)
		if err != nil {
			res.fail("Connection URI", err, rest...)
			return
		}
		if !u.SRV {
			res.ok("Connection URI", fmt.Sprintf("MongoDB Standard URI, hosts: %d.", len(u.Hosts)))
		} else {
			res.ok("Connection URI", "MongoDB SRV URI (Atlas / DNS SRV).")
			hosts, txt, err := lookupMongo(ctx, u)
			if err != nil {
				res.fail("DNS", err, append([]string{"Network"}, rest...)...)
				return
			}
			text := "Servers found: " + strings.Join(hosts, ", ") + "."
			if txt != "" {
				text += " Options from DNS: " + clip(txt) + "."
			}
			res.ok("DNS", text)
		}
	}
	eng := newMongoDB(in, secret, dial).(*mongoEngine)
	defer eng.close()
	st := blankStatus("")
	err := eng.collect(ctx, &reading{Status: &st, counters: map[string]float64{}})
	if err != nil {
		switch outcomeOf(err) {
		case OutcomeAuth:
			res.ok("Network", "The server answers.")
			res.fail("Sign-in", err, rest[1:]...)
		case OutcomeDNS:
			res.fail("DNS", err, append([]string{"Network"}, rest...)...)
		case OutcomeTLS:
			res.fail("TLS/SSL", err, rest...)
		case OutcomeURI:
			res.fail("Connection URI", err, rest...)
		case OutcomeFailed:
			res.ok("Network", "The server answers.")
			res.fail("Reading metrics", err, rest[1:]...)
		default:
			res.fail("Network", err, rest...)
		}
		return
	}
	started := time.Now()
	if _, err := eng.hello(ctx); err == nil {
		res.LatencyMS = limit(float64(time.Since(started).Microseconds()) / 1000)
		res.ok("Network", fmt.Sprintf("Answers in %.1f ms.", *res.LatencyMS))
	} else {
		res.fail("Network", err, rest...)
		return
	}
	if in.encrypted() {
		res.ok("TLS/SSL", "The connection is encrypted.")
	}
	if in.User == "" {
		res.ok("Sign-in", "No account was given, and none was asked for.")
	} else {
		res.ok("Sign-in", "The database accepted the account.")
	}
	res.ok("Version", cmp.Or(st.Version, "Not told to this account."))
	kind := cmp.Or(st.Replication.Kind, "Standalone MongoDB server")
	if eng.atlas() {
		kind += " on MongoDB Atlas"
	}
	if n := len(st.Replication.Peers); n > 0 {
		kind += fmt.Sprintf(", servers: %d", n+1)
	}
	res.ok("Deployment", kind+".")
	res.encryption(in)
	res.permissions(eng.permissions(ctx))
}

// ReportRow is one database over a period. The figures are of the time it was
// watched: nothing is known of the hours the application was closed.
type ReportRow struct {
	InstanceID string `json:"instanceId"`
	Name       string `json:"name"`
	Engine     string `json:"engine"`
	Samples    int    `json:"samples"`
	// Availability is nil when the database was never reached or missed.
	Availability *float64           `json:"availability"`
	Metrics      map[string]Summary `json:"metrics"`
	Alerts       int                `json:"alerts"`
	Critical     int                `json:"critical"`
	Backup       string             `json:"backup"`
}

func (m *Manager) Report(ids []string, from, to time.Time) ([]ReportRow, error) {
	if m.history == nil {
		return nil, errors.New(m.historyProblem)
	}
	if !from.Before(to) {
		return nil, errors.New("the start must lie before the end")
	}
	alerts := m.Alerts()
	backups := map[string]string{}
	for _, st := range m.Statuses() {
		backups[st.ID] = st.Backup.State
	}
	out := []ReportRow{}
	for _, in := range m.List() {
		if len(ids) > 0 && !slices.Contains(ids, in.ID) {
			continue
		}
		metrics, n, err := m.history.summary(in.ID, from, to, time.Now())
		if err != nil {
			return nil, err
		}
		row := ReportRow{InstanceID: in.ID, Name: in.Name, Engine: in.Engine, Samples: n, Metrics: metrics, Backup: backups[in.ID]}
		if up, ok := metrics["up"]; ok {
			row.Availability = limit(up.Avg * 100)
		}
		for _, a := range alerts {
			if a.InstanceID == in.ID && !a.started.Before(from) && a.started.Before(to) {
				row.Alerts++
				if a.Severity == Critical {
					row.Critical++
				}
			}
		}
		out = append(out, row)
	}
	return out, nil
}
