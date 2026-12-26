package databases

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	Warning  = "warning"
	Critical = "critical"

	AlertActive       = "active"
	AlertAcknowledged = "acknowledged"
	AlertResolved     = "resolved"

	maxAlertEvents = 100
)

// Rule raises an alert when a metric stays past a threshold for a while.
type Rule struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Metric string `json:"metric"`
	// Below alerts on low values, such as a cache hit ratio.
	Below    bool     `json:"below"`
	Warning  *float64 `json:"warning"`
	Critical *float64 `json:"critical"`
	// ForSeconds is how long the value has to stay there.
	ForSeconds int `json:"forSeconds"`
	// CooldownSeconds is how soon after its end the same problem counts as the
	// old alert coming back, not as a new one.
	CooldownSeconds int  `json:"cooldownSeconds"`
	Enabled         bool `json:"enabled"`
	// InstanceIDs limits the rule to some databases. Empty means all.
	InstanceIDs []string `json:"instanceIds"`
	BuiltIn     bool     `json:"builtIn"`
}

type AlertEvent struct {
	At   string `json:"at"`
	Text string `json:"text"`
}

type Alert struct {
	ID         string  `json:"id"`
	RuleID     string  `json:"ruleId"`
	Name       string  `json:"name"`
	InstanceID string  `json:"instanceId"`
	Instance   string  `json:"instance"`
	Metric     string  `json:"metric"`
	Subject    string  `json:"subject"`
	Severity   string  `json:"severity"`
	State      string  `json:"state"`
	Value      float64 `json:"value"`
	Peak       float64 `json:"peak"`
	Threshold  float64 `json:"threshold"`
	Below      bool    `json:"below"`
	// Problem is what the database said, for a lost connection.
	Problem    string       `json:"problem"`
	StartedAt  string       `json:"startedAt"`
	ResolvedAt string       `json:"resolvedAt"`
	MutedUntil string       `json:"mutedUntil"`
	Events     []AlertEvent `json:"events"`

	started, resolved time.Time
}

func (a *Alert) note(at time.Time, text string) {
	a.Events = append(a.Events, AlertEvent{At: at.UTC().Format(time.RFC3339), Text: text})
	if len(a.Events) > maxAlertEvents {
		a.Events = a.Events[len(a.Events)-maxAlertEvents:]
	}
}

func limit(v float64) *float64 { return &v }

func defaultRules() []Rule {
	rule := func(id, name, metric string, warning, critical *float64, forSeconds int) Rule {
		return Rule{
			ID: id, Name: name, Metric: metric, Warning: warning, Critical: critical, ForSeconds: forSeconds,
			CooldownSeconds: 600, Enabled: true, InstanceIDs: []string{}, BuiltIn: true,
		}
	}
	rules := []Rule{
		rule("offline", "Database offline", "offline", nil, limit(1), 10),
		rule("connection", "Database connection lost", "connection_lost", limit(1), nil, 30),
		rule("cpu", "High CPU usage", "cpu_pct", limit(80), limit(90), 120),
		rule("memory", "High RAM usage", "mem_pct", limit(80), limit(90), 120),
		rule("disk", "High disk consumption", "disk_pct", limit(80), limit(90), 60),
		rule("disk-io", "High disk I/O", "disk_busy_pct", limit(80), limit(95), 120),
		rule("disk-io-baseline", "Disk I/O above its baseline", "disk_io_baseline", limit(3), limit(6), 120),
		rule("disk-latency", "High disk latency", "disk_latency_ms", limit(50), limit(200), 60),
		rule("connections", "High connections", "connections_pct", limit(80), limit(90), 30),
		rule("slow-queries", "Slow queries", "slow_queries", limit(10), limit(60), 60),
		rule("latency", "High query latency", "latency_ms", limit(250), limit(1000), 60),
		rule("lag", "Replication lag", "replication_lag_s", limit(30), limit(300), 60),
		rule("replication", "Replication broken", "replication_broken", nil, limit(1), 30),
		rule("node", "Cluster node failure", "nodes_down", nil, limit(1), 30),
		rule("deadlocks", "Deadlocks", "deadlocks", limit(1), limit(10), 0),
		rule("backup", "Backup failure", "backup_failed", nil, limit(1), 0),
		rule("engine-memory", "Memory limit of the database", "memory_limit_pct", limit(80), limit(95), 60),
	}
	// It needs a day of history to mean something, and a threshold to suit it.
	rules[6].Enabled = false
	return rules
}

// withDefaults adds rules that a newer version brought to the saved ones.
func withDefaults(saved []Rule) []Rule {
	out := slices.Clone(saved)
	for _, d := range defaultRules() {
		if !slices.ContainsFunc(out, func(r Rule) bool { return r.ID == d.ID }) {
			out = append(out, d)
		}
	}
	return out
}

func (r *Rule) validate() error {
	r.Name, r.Metric = strings.TrimSpace(r.Name), strings.TrimSpace(r.Metric)
	if r.InstanceIDs == nil {
		r.InstanceIDs = []string{}
	}
	switch {
	case r.Name == "" || len(r.Name) > maxNameLen:
		return errors.New("enter a name for the rule")
	case r.Metric == "":
		return errors.New("choose a metric")
	case r.Warning == nil && r.Critical == nil:
		return errors.New("enter a warning or a critical threshold")
	case r.ForSeconds < 0 || r.ForSeconds > 86400 || r.CooldownSeconds < 0 || r.CooldownSeconds > 7*86400:
		return errors.New("the duration is out of range")
	}
	if r.Warning != nil && r.Critical != nil && *r.Warning != *r.Critical && (*r.Warning > *r.Critical) != r.Below {
		return errors.New("the critical threshold must lie beyond the warning one")
	}
	return nil
}

// judge returns the severity of v, "" when it is fine.
func (r Rule) judge(v float64) (severity string, threshold float64) {
	past := func(t *float64) bool { return t != nil && (v >= *t && !r.Below || v <= *t && r.Below) }
	switch {
	case past(r.Critical):
		return Critical, *r.Critical
	case past(r.Warning):
		return Warning, *r.Warning
	default:
		return "", 0
	}
}

func (r Rule) covers(instance string) bool {
	return r.Enabled && (len(r.InstanceIDs) == 0 || slices.Contains(r.InstanceIDs, instance))
}

type alertKey struct{ rule, instance, subject string }

func (a *Alert) key() alertKey { return alertKey{a.RuleID, a.InstanceID, a.Subject} }

type watchState struct {
	since    time.Time
	severity string
	good     int
	// dismissed is when the user resolved an alert whose cause is still there.
	dismissed time.Time
}

// alerter turns readings into alerts. One problem has one alert, however long
// it lasts.
type alerter struct {
	mu     sync.Mutex
	rules  []Rule
	mutes  map[string]time.Time
	alerts []Alert // Newest first.
	watch  map[alertKey]*watchState
	save   func(Alert)
	// notify is told of what the user should hear about. quiet is only for
	// showing the new state.
	notify func(a Alert, quiet bool)
}

func (r *alerter) find(k alertKey, open bool) *Alert {
	for i := range r.alerts {
		if a := &r.alerts[i]; a.key() == k && (a.State != AlertResolved) == open {
			return a
		}
	}
	return nil
}

type measured struct {
	subject string
	value   float64
}

// evaluate checks one reading. A metric that was not measured changes nothing:
// not knowing is no recovery.
func (r *alerter) evaluate(in Instance, st *Status, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, rule := range r.rules {
		if !rule.covers(in.ID) {
			continue
		}
		var values []measured
		if rule.Metric == "disk_pct" && len(st.Filesystems) > 0 {
			for _, fs := range st.Filesystems {
				if fs.TotalBytes > 0 && !fs.ReadOnly {
					values = append(values, measured{fs.Mount, fs.UsedPercent})
				}
			}
		} else if v, ok := st.Metrics[rule.Metric]; ok {
			values = append(values, measured{"", v})
		}
		if rule.Metric == "disk_pct" && len(st.Filesystems) > 0 {
			for i := range r.alerts {
				a := &r.alerts[i]
				if a.RuleID == rule.ID && a.InstanceID == in.ID && a.State != AlertResolved && !slices.ContainsFunc(values, func(m measured) bool { return m.subject == a.Subject }) {
					r.resolve(a, now, "The filesystem is no longer mounted")
				}
			}
		}
		for _, v := range values {
			r.check(rule, in, v, st.Problem, now)
		}
	}
}

func (r *alerter) check(rule Rule, in Instance, m measured, problem string, now time.Time) {
	k := alertKey{rule.ID, in.ID, m.subject}
	w := r.watch[k]
	if w == nil {
		w = &watchState{}
		r.watch[k] = w
	}
	severity, threshold := rule.judge(m.value)
	open := r.find(k, true)
	if severity == "" {
		w.since, w.severity, w.dismissed = time.Time{}, "", time.Time{}
		w.good++
		// Two good readings, so that a value on the edge does not flap.
		if open != nil && (w.good >= 2 || rule.ForSeconds == 0) {
			open.Value = m.value
			r.resolve(open, now, "Recovered")
		}
		return
	}
	w.good = 0
	if w.since.IsZero() || severity == Critical && w.severity == Warning {
		w.since = now
	}
	w.severity = severity
	if open != nil {
		open.Value = m.value
		if m.value > open.Peak != rule.Below {
			open.Peak = m.value
		}
		if severity != open.Severity && (severity == Warning || now.Sub(w.since) >= time.Duration(rule.ForSeconds)*time.Second) {
			worse := severity == Critical
			open.Severity, open.Threshold = severity, threshold
			open.note(now, "Now "+severity)
			if worse && open.State == AlertAcknowledged {
				open.State = AlertActive
			}
			r.changed(open, !worse || r.muted(k, now))
		}
		return
	}
	if now.Sub(w.since) < time.Duration(rule.ForSeconds)*time.Second {
		return
	}
	cooldown := time.Duration(rule.CooldownSeconds) * time.Second
	if !w.dismissed.IsZero() && now.Sub(w.dismissed) < cooldown {
		return
	}
	if last := r.find(k, false); last != nil && w.dismissed.IsZero() && now.Sub(last.resolved) < cooldown {
		last.State, last.ResolvedAt, last.Severity, last.Threshold = AlertActive, "", severity, threshold
		last.Value, last.Problem = m.value, problemFor(rule, problem)
		last.note(now, "Came back")
		r.changed(last, true)
		return
	}
	w.dismissed = time.Time{}
	a := Alert{
		ID: newID(), RuleID: rule.ID, Name: rule.Name, InstanceID: in.ID, Instance: in.Name, Metric: rule.Metric,
		Subject: m.subject, Severity: severity, State: AlertActive, Value: m.value, Peak: m.value, Threshold: threshold,
		Below: rule.Below, Problem: problemFor(rule, problem), StartedAt: now.UTC().Format(time.RFC3339), Events: []AlertEvent{}, started: now,
	}
	if until := r.mutes[muteKey(k)]; until.After(now) {
		a.MutedUntil = until.UTC().Format(time.RFC3339)
	}
	a.note(now, "Started as "+severity)
	r.alerts = slices.Insert(r.alerts, 0, a)
	r.changed(&r.alerts[0], r.muted(k, now))
}

func problemFor(rule Rule, problem string) string {
	if rule.Metric == "offline" || rule.Metric == "connection_lost" {
		return problem
	}
	return ""
}

func muteKey(k alertKey) string { return k.rule + "/" + k.instance }

func (r *alerter) muted(k alertKey, now time.Time) bool { return r.mutes[muteKey(k)].After(now) }

func (r *alerter) resolve(a *Alert, now time.Time, why string) {
	a.State, a.resolved, a.ResolvedAt = AlertResolved, now, now.UTC().Format(time.RFC3339)
	a.note(now, why)
	r.changed(a, r.muted(a.key(), now) || why != "Recovered")
}

func (r *alerter) changed(a *Alert, quiet bool) {
	r.save(*a)
	c := *a
	c.Events = slices.Clone(a.Events)
	r.notify(c, quiet)
}

func (r *alerter) list() []Alert {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Alert, len(r.alerts))
	for i, a := range r.alerts {
		a.Events = slices.Clone(a.Events)
		out[i] = a
	}
	return out
}

func (r *alerter) act(id string, f func(a *Alert) error) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.alerts {
		if r.alerts[i].ID == id {
			return f(&r.alerts[i])
		}
	}
	return errors.New("this alert is no longer kept")
}

func (r *alerter) acknowledge(id string, now time.Time) error {
	return r.act(id, func(a *Alert) error {
		if a.State != AlertActive {
			return errors.New("only an active alert can be acknowledged")
		}
		a.State = AlertAcknowledged
		a.note(now, "Acknowledged")
		r.changed(a, true)
		return nil
	})
}

func (r *alerter) dismiss(id string, now time.Time) error {
	return r.act(id, func(a *Alert) error {
		if a.State == AlertResolved {
			return errors.New("this alert is resolved already")
		}
		if w := r.watch[a.key()]; w != nil {
			w.dismissed = now
		}
		r.resolve(a, now, "Resolved by hand")
		return nil
	})
}

func (r *alerter) mute(id string, until, now time.Time) error {
	return r.act(id, func(a *Alert) error {
		k := muteKey(a.key())
		if until.After(now) {
			r.mutes[k] = until
			a.MutedUntil = until.UTC().Format(time.RFC3339)
			a.note(now, fmt.Sprintf("Muted for %s", until.Sub(now).Round(time.Minute)))
		} else {
			delete(r.mutes, k)
			a.MutedUntil = ""
			a.note(now, "Unmuted")
		}
		r.changed(a, true)
		return nil
	})
}

// worst is the highest severity open for an instance.
func (r *alerter) worst(instance string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	worst := ""
	for _, a := range r.alerts {
		if a.InstanceID != instance || a.State == AlertResolved {
			continue
		}
		if a.Severity == Critical {
			return Critical
		}
		worst = Warning
	}
	return worst
}

// drop ends the open alerts that match, whose database or rule is gone.
func (r *alerter) drop(match func(a *Alert) bool, now time.Time, why string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.alerts {
		if a := &r.alerts[i]; a.State != AlertResolved && match(a) {
			delete(r.watch, a.key())
			r.resolve(a, now, why)
		}
	}
}
