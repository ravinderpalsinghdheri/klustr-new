package databases

import (
	"context"
	"errors"
	"fmt"
	"slices"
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

// Test tries a database that need not be saved. Without a secret of its own it
// uses the one kept for the instance.
func (m *Manager) Test(ctx context.Context, in Instance, secret *string) ([]Check, error) {
	in, err := normalize(in)
	if err != nil {
		return nil, err
	}
	password := ""
	if secret != nil {
		password = *secret
	} else {
		m.mu.Lock()
		password = m.secrets.memory[in.ID]
		m.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	host := make(chan []Check, 1)
	go func() { host <- m.testHost(ctx, in) }()

	checks := []Check{}
	dial := m.dialer(in)
	started := time.Now()
	dialCtx, stop := context.WithTimeout(ctx, dialTimeout+7*time.Second)
	conn, err := dial(dialCtx, "tcp", in.address())
	stop()
	if err != nil {
		checks = append(checks, Check{"Network", CheckFailed, clip(err.Error())})
		for _, name := range []string{"Sign-in", "Version", "Monitoring permissions"} {
			checks = append(checks, Check{name, CheckSkipped, ""})
		}
	} else {
		_ = conn.Close()
		checks = append(checks, Check{"Network", CheckOK, fmt.Sprintf("Connected in %d ms.", time.Since(started).Milliseconds())})
		checks = append(checks, m.testDatabase(ctx, in, password, dial)...)
	}
	return append(checks, <-host...), nil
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

func (m *Manager) testDatabase(ctx context.Context, in Instance, secret string, dial dialFunc) []Check {
	eng, err := newEngine(in, secret, dial)
	if err != nil {
		return []Check{{"Sign-in", CheckFailed, clip(err.Error())}}
	}
	defer eng.close()
	st := blankStatus("")
	r := &reading{Status: &st, counters: map[string]float64{}}
	if err := eng.collect(ctx, r); err != nil {
		name := "Sign-in"
		if classify(err) == StateError {
			name = "Reading metrics"
		}
		return []Check{{name, CheckFailed, clip(err.Error())}, {"Version", CheckSkipped, ""}, {"Monitoring permissions", CheckSkipped, ""}}
	}
	out := []Check{{"Sign-in", CheckOK, "The database accepted the account."}, {"Version", CheckOK, st.Version}}
	if st.Replication.Kind != "" {
		out = append(out, Check{"Cluster", CheckOK, st.Replication.Kind + ", " + st.Replication.Role})
	}
	if in.TLS == TLSOff && in.Route == RouteDirect && in.Host != "localhost" && in.Host != "127.0.0.1" {
		out = append(out, Check{"Encryption", CheckWarning, "TLS is off, so what the database sends can be read on the way."})
	}
	return append(out, eng.permissions(ctx)...)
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
