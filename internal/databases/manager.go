package databases

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/zalando/go-keyring"
)

// Events is how the Manager reaches the frontend.
type Events struct {
	Status func(Status)
	// Alert is told of every change of an alert. quiet means the user need not
	// be told, only shown.
	Alert func(a Alert, quiet bool)
}

type Manager struct {
	path    string
	outside Outside
	events  Events
	links   *links
	alerter *alerter
	history *history
	// historyProblem is why there is no history.
	historyProblem string
	useKeyring     bool

	mu       sync.Mutex
	ctx      context.Context
	stop     context.CancelFunc
	data     fileData
	monitors map[string]*monitor
	secrets  secrets
}

func defaultDir() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "klustr")
}

func NewManager(outside Outside, events Events) *Manager {
	return newManager(defaultDir(), outside, events)
}

func newManager(dir string, outside Outside, events Events) *Manager {
	m := &Manager{
		path: filepath.Join(dir, "databases.json"), outside: outside, events: events, useKeyring: true,
		links:    &links{login: outside.Login, open: map[string]*sharedLink{}},
		monitors: map[string]*monitor{}, secrets: secrets{memory: map[string]string{}, where: map[string]string{}},
	}
	m.alerter = &alerter{watch: map[alertKey]*watchState{}, mutes: map[string]time.Time{}, rules: defaultRules(), save: m.saveAlert, notify: m.alertChanged}
	return m
}

func (m *Manager) alertChanged(a Alert, quiet bool) {
	if m.events.Alert != nil {
		m.events.Alert(a, quiet)
	}
}

func (m *Manager) saveAlert(a Alert) {
	if m.history != nil {
		_ = m.history.saveAlert(a)
	}
}

// Start loads what is saved and begins to collect.
func (m *Manager) Start(ctx context.Context) error {
	data, err := loadFile(m.path)
	if err != nil {
		return err
	}
	if m.history, err = openHistory(filepath.Join(filepath.Dir(m.path), "databases-history.db")); err != nil {
		m.historyProblem = "The history cannot be kept: " + err.Error()
	} else if kept, err := m.history.alerts(); err == nil {
		for i := range kept {
			kept[i].resolved, _ = time.Parse(time.RFC3339, kept[i].ResolvedAt)
		}
		m.alerter.alerts = kept
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.data = data
	m.ctx, m.stop = context.WithCancel(ctx)
	m.alerter.rules = withDefaults(data.Rules)
	if data.Mutes != nil {
		m.alerter.mutes = data.Mutes
	}
	for _, in := range data.Instances {
		m.startLocked(in)
	}
	go m.tidy(m.ctx)
	return nil
}

func (m *Manager) tidy(ctx context.Context) {
	tick := time.NewTicker(rollupStep * time.Second)
	defer tick.Stop()
	for {
		if m.history != nil {
			_ = m.history.rollup(m.ids(), time.Now())
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (m *Manager) ids() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, len(m.data.Instances))
	for i, in := range m.data.Instances {
		out[i] = in.ID
	}
	return out
}

// Shutdown stops every collector and closes every connection.
func (m *Manager) Shutdown() {
	m.mu.Lock()
	if m.stop != nil {
		m.stop()
	}
	monitors := m.monitors
	m.monitors = map[string]*monitor{}
	m.mu.Unlock()
	deadline := time.After(3 * time.Second)
	for _, w := range monitors {
		select {
		case <-w.done:
		case <-deadline:
		}
	}
	m.links.retain(nil)
	if m.history != nil {
		m.history.close()
	}
}

func (m *Manager) startLocked(in Instance) {
	w := &monitor{m: m, in: in, done: make(chan struct{}), kick: make(chan struct{}, 1), status: blankStatus(in.ID)}
	m.monitors[in.ID] = w
	if in.Paused {
		w.status.State = StatePaused
		w.cancel = func() {}
		close(w.done)
		return
	}
	ctx, cancel := context.WithCancel(m.ctx)
	w.cancel = cancel
	secret, inMemory := m.secrets.memory[in.ID]
	where := m.secrets.where[in.ID]
	go func() {
		// The keyring may keep the user waiting, which must not hold up the rest.
		if !inMemory && m.useKeyring {
			if s, err := keyringGet(in.ID); err == nil {
				secret, where = s, SecretKeyring
				m.mu.Lock()
				m.secrets.memory[in.ID], m.secrets.where[in.ID] = secret, where
				m.mu.Unlock()
			}
		}
		if where == "" {
			where = SecretNone
		}
		w.mu.Lock()
		w.secret, w.status.SecretIn = secret, where
		w.mu.Unlock()
		w.run(ctx)
	}()
}

func (m *Manager) stopLocked(id string) {
	if w := m.monitors[id]; w != nil {
		w.cancel()
		delete(m.monitors, id)
	}
}

func (m *Manager) publish(st Status) {
	m.mu.Lock()
	w := m.monitors[st.ID]
	m.mu.Unlock()
	if w == nil || m.events.Status == nil {
		return
	}
	m.events.Status(m.finish(st))
}

// finish adds what follows from the alerts and from the other databases.
func (m *Manager) finish(st Status) Status {
	switch st.State {
	case StateOffline:
		st.Health = HealthOffline
	case StateOnline:
		if st.Health = m.alerter.worst(st.ID); st.Health == "" {
			st.Health = HealthHealthy
		}
	default:
		st.Health = HealthUnknown
	}
	return st
}

// record keeps a reading and lets the rules judge it.
func (m *Manager) record(in Instance, st *Status, now time.Time) {
	if m.history != nil {
		_ = m.history.add(in.ID, now, st.Metrics)
	}
	m.alerter.evaluate(in, st, now)
}

func (m *Manager) List() []Instance {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Instance{}, m.data.Instances...)
}

func (m *Manager) Statuses() []Status {
	m.mu.Lock()
	monitors := make([]*monitor, 0, len(m.monitors))
	for _, w := range m.monitors {
		monitors = append(monitors, w)
	}
	m.mu.Unlock()
	out := []Status{}
	for _, w := range monitors {
		out = append(out, m.finish(w.snapshot()))
	}
	return out
}

func (m *Manager) instance(id string) (Instance, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, in := range m.data.Instances {
		if in.ID == id {
			return in, nil
		}
	}
	return Instance{}, errors.New("this database is no longer in the list")
}

// Save adds or changes a database. A nil secret keeps the one it has.
func (m *Manager) Save(in Instance, secret *string) (Instance, error) {
	in, secret = takeAccount(in, secret)
	in, err := normalize(in)
	if err != nil {
		return in, err
	}
	m.mu.Lock()
	instances := slices.Clone(m.data.Instances)
	i := slices.IndexFunc(instances, func(o Instance) bool { return o.ID == in.ID && in.ID != "" })
	if slices.ContainsFunc(instances, func(o Instance) bool { return o.ID != in.ID && strings.EqualFold(o.Name, in.Name) }) {
		m.mu.Unlock()
		return in, fmt.Errorf("there is already a database named %q", in.Name)
	}
	switch {
	case i >= 0:
		instances[i] = in
	case in.ID != "":
		m.mu.Unlock()
		return in, errors.New("this database is no longer in the list")
	default:
		in.ID = newID()
		instances = append(instances, in)
	}
	data := m.data
	data.Instances = instances
	if err := saveFile(m.path, data); err != nil {
		m.mu.Unlock()
		return in, err
	}
	m.data = data
	m.mu.Unlock()

	where := ""
	if secret != nil {
		where = m.keepSecret(in.ID, *secret)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if secret != nil {
		m.secrets.memory[in.ID], m.secrets.where[in.ID] = *secret, where
	}
	m.stopLocked(in.ID)
	m.startLocked(in)
	m.retainLocked()
	if in.Paused {
		m.alerter.drop(func(a *Alert) bool { return a.InstanceID == in.ID }, time.Now(), "Monitoring was paused")
	}
	return in, nil
}

func (m *Manager) keepSecret(id, secret string) string {
	if !m.useKeyring {
		return SecretMemory
	}
	if secret == "" {
		keyringDelete(id)
		return SecretNone
	}
	if err := keyringSet(id, secret); err != nil {
		return SecretMemory
	}
	return SecretKeyring
}

func (m *Manager) retainLocked() {
	needed := map[string]bool{}
	for _, in := range m.data.Instances {
		if !in.Paused && (in.Route == RouteSSH || in.HostSource == HostServer) {
			needed[in.ServerID] = true
		}
	}
	m.links.retain(needed)
}

// Remove takes a database out of the list, with its password and history. The
// database itself is not touched.
func (m *Manager) Remove(id string) error {
	in, err := m.instance(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	data := m.data
	data.Instances = slices.DeleteFunc(slices.Clone(data.Instances), func(o Instance) bool { return o.ID == id })
	if err := saveFile(m.path, data); err != nil {
		m.mu.Unlock()
		return err
	}
	m.data = data
	w := m.monitors[id]
	m.stopLocked(id)
	delete(m.secrets.memory, id)
	delete(m.secrets.where, id)
	m.retainLocked()
	m.mu.Unlock()
	if w != nil {
		select {
		case <-w.done:
		case <-time.After(collectTimeout):
		}
	}
	m.alerter.drop(func(a *Alert) bool { return a.InstanceID == id }, time.Now(), in.Name+" was removed")
	if m.history != nil {
		m.history.forget(id)
	}
	if m.useKeyring {
		if err := keyring.Delete(keyringService, id); err != nil && !errors.Is(err, keyring.ErrNotFound) {
			return nil // There was no keyring to keep it in.
		}
	}
	return nil
}

// Refresh reads a database now, whatever its interval.
func (m *Manager) Refresh(id string) error {
	m.mu.Lock()
	w := m.monitors[id]
	m.mu.Unlock()
	if w == nil {
		return errors.New("this database is no longer in the list")
	}
	select {
	case w.kick <- struct{}{}:
	default:
	}
	return nil
}

func (m *Manager) monitor(id string) (*monitor, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w := m.monitors[id]
	if w == nil {
		return nil, errors.New("this database is no longer in the list")
	}
	if w.in.Paused {
		return nil, errors.New("monitoring is paused")
	}
	return w, nil
}

// Section reads the tables of a detail tab from the database itself.
func (m *Manager) Section(ctx context.Context, id, name string) ([]Table, error) {
	w, err := m.monitor(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, w.in.atLeast(sectionTimeout))
	defer cancel()
	// A connection of its own, so that a slow tab does not delay the collector.
	w.mu.Lock()
	secret := w.secret
	w.mu.Unlock()
	eng, err := newEngine(w.in, secret, m.dialer(w.in))
	if err != nil {
		return nil, err
	}
	defer eng.close()
	tables, err := eng.section(ctx, name)
	if errors.Is(err, context.DeadlineExceeded) {
		err = errors.New("the database did not answer in time")
	}
	return tables, err
}

func (m *Manager) History(ids, metrics []string, from, to time.Time) ([]Series, error) {
	if m.history == nil {
		return nil, errors.New(m.historyProblem)
	}
	if !from.Before(to) {
		return nil, errors.New("the start must lie before the end")
	}
	out := []Series{}
	for _, id := range ids {
		in, err := m.instance(id)
		if err != nil {
			continue
		}
		s, err := m.history.series(id, metrics, from, to, time.Now(), in.IntervalSeconds)
		if err != nil {
			return nil, err
		}
		out = append(out, s...)
	}
	return out, nil
}

func (m *Manager) Alerts() []Alert { return m.alerter.list() }

func (m *Manager) Rules() []Rule {
	m.alerter.mu.Lock()
	defer m.alerter.mu.Unlock()
	return slices.Clone(m.alerter.rules)
}

func (m *Manager) storeRules(rules []Rule, mutes map[string]time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	data := m.data
	data.Rules, data.Mutes = rules, mutes
	if err := saveFile(m.path, data); err != nil {
		return err
	}
	m.data = data
	return nil
}

func (m *Manager) SaveRule(rule Rule) error {
	if err := rule.validate(); err != nil {
		return err
	}
	rules := m.Rules()
	i := slices.IndexFunc(rules, func(r Rule) bool { return r.ID == rule.ID && rule.ID != "" })
	if i >= 0 {
		rule.BuiltIn = rules[i].BuiltIn
		rules[i] = rule
	} else {
		rule.ID, rule.BuiltIn = newID(), false
		rules = append(rules, rule)
	}
	return m.applyRules(rules)
}

func (m *Manager) applyRules(rules []Rule) error {
	if err := m.storeRules(rules, m.mutes()); err != nil {
		return err
	}
	m.alerter.mu.Lock()
	m.alerter.rules = rules
	m.alerter.mu.Unlock()
	m.alerter.drop(func(a *Alert) bool {
		return !slices.ContainsFunc(rules, func(r Rule) bool { return r.ID == a.RuleID && r.covers(a.InstanceID) })
	}, time.Now(), "The rule no longer applies")
	return nil
}

// RemoveRule deletes a rule of the user, or puts a built-in one back.
func (m *Manager) RemoveRule(id string) error {
	rules := slices.DeleteFunc(m.Rules(), func(r Rule) bool { return r.ID == id })
	return m.applyRules(withDefaults(rules))
}

func (m *Manager) mutes() map[string]time.Time {
	m.alerter.mu.Lock()
	defer m.alerter.mu.Unlock()
	out := map[string]time.Time{}
	for k, until := range m.alerter.mutes {
		if until.After(time.Now()) {
			out[k] = until
		}
	}
	return out
}

func (m *Manager) AcknowledgeAlert(id string) error { return m.alerter.acknowledge(id, time.Now()) }
func (m *Manager) ResolveAlert(id string) error     { return m.alerter.dismiss(id, time.Now()) }

// MuteAlert keeps the rule of an alert silent for its database. Zero minutes
// ends that.
func (m *Manager) MuteAlert(id string, minutes int) error {
	now := time.Now()
	if err := m.alerter.mute(id, now.Add(time.Duration(minutes)*time.Minute), now); err != nil {
		return err
	}
	return m.storeRules(m.Rules(), m.mutes())
}

// HistoryProblem is why there is no history, "" when there is one.
func (m *Manager) HistoryProblem() string { return m.historyProblem }
