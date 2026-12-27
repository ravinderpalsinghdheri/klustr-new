package databases

import (
	"context"
	"errors"
	"maps"
	"math"
	"net"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	dialTimeout    = 8 * time.Second
	collectTimeout = 20 * time.Second
	sectionTimeout = 25 * time.Second
	maxAnswer      = 16 << 20
	// slowEvery is how often the figures that cost the database more are read.
	slowEvery    = 5 * time.Minute
	deadlockSpan = 5 * time.Minute
)

var retryDelays = []time.Duration{5 * time.Second, 10 * time.Second, 20 * time.Second, 40 * time.Second, 60 * time.Second}

const (
	StateConnecting = "connecting"
	StateOnline     = "online"
	// StateOffline is a database that does not answer.
	StateOffline = "offline"
	// StateAuth is one that refuses the sign-in.
	StateAuth = "auth"
	// StateError is one that answers, but not with what was asked for.
	StateError = "error"
	// StateUnreachable is a failure on the way there. The database may be fine.
	StateUnreachable = "unreachable"
	StatePaused      = "paused"

	HealthHealthy = "healthy"
	HealthOffline = "offline"
	HealthUnknown = "unknown"
)

// Peer is another member of the cluster a database belongs to, as that
// database sees it.
type Peer struct {
	Name  string `json:"name"`
	Addr  string `json:"addr"`
	Role  string `json:"role"`
	State string `json:"state"`
	// Healthy is false for a member that is down or not replicating.
	Healthy    bool     `json:"healthy"`
	LagSeconds *float64 `json:"lagSeconds"`
	LagBytes   *float64 `json:"lagBytes"`
	Detail     string   `json:"detail"`
	// InstanceID is set for a peer that is monitored itself.
	InstanceID string `json:"instanceId"`
}

type Replication struct {
	// Kind names the technology, "" for a database on its own.
	Kind string `json:"kind"`
	Role string `json:"role"`
	// Key is the same for all members of a cluster.
	Key string `json:"key"`
	// Self are names this member may go by in the lists of the others.
	Self     []string `json:"self"`
	Upstream string   `json:"upstream"`
	Mode     string   `json:"mode"`
	Problem  string   `json:"problem"`
	Peers    []Peer   `json:"peers"`
	// Operated names the cluster for an operator that runs it, and Phase is what
	// the operator says of it.
	Operated string `json:"operated"`
	Phase    string `json:"phase"`
}

// Status is the last reading of a database.
type Status struct {
	ID      string `json:"id"`
	State   string `json:"state"`
	Health  string `json:"health"`
	Problem string `json:"problem"`
	// NeedsSecret is set when a password would help and none is known.
	NeedsSecret bool   `json:"needsSecret"`
	SecretIn    string `json:"secretIn"`
	Version     string `json:"version"`
	DataDir     string `json:"dataDir"`
	// Metrics holds what was measured, and Notes why something was not.
	Metrics       map[string]float64 `json:"metrics"`
	Notes         map[string]string  `json:"notes"`
	Filesystems   []Filesystem       `json:"filesystems"`
	HostProblem   string             `json:"hostProblem"`
	Replication   Replication        `json:"replication"`
	Backup        Backup             `json:"backup"`
	LastSuccessAt string             `json:"lastSuccessAt"`
	LastAttemptAt string             `json:"lastAttemptAt"`
	NextAttemptAt string             `json:"nextAttemptAt"`
}

func blankStatus(id string) Status {
	return Status{
		ID: id, State: StateConnecting, Health: HealthUnknown, Metrics: map[string]float64{}, Notes: map[string]string{},
		Filesystems: []Filesystem{}, Replication: Replication{Self: []string{}, Peers: []Peer{}}, Backup: Backup{Files: []BackupFile{}},
	}
}

// reading is what an engine fills in. Counters only grow; two readings turn
// them into rates.
type reading struct {
	*Status
	counters map[string]float64
	slow     bool // Whether to read the costly figures too.
	// source is the server that answered, where it need not be the same each time.
	source string
}

func (r *reading) gauge(name string, v float64) {
	if !math.IsNaN(v) && !math.IsInf(v, 0) {
		r.Metrics[name] = v
	}
}

func (r *reading) counter(name string, v float64) { r.counters[name] = v }
func (r *reading) note(name, why string)          { r.Notes[name] = why }

// engine talks to one database.
type engine interface {
	// collect reads the metrics.
	collect(ctx context.Context, r *reading) error
	// section reads the tables of a detail tab.
	section(ctx context.Context, name string) ([]Table, error)
	// logs reads the latest entries of a log the database itself can show.
	logs(ctx context.Context, kind string, lines int) (Log, error)
	// permissions tells what the account cannot see.
	permissions(ctx context.Context) []Check
	close()
}

// authError is a refused sign-in.
type authError struct{ err error }

func (e authError) Error() string { return e.err.Error() }
func (e authError) Unwrap() error { return e.err }

func classify(err error) string {
	var route routeError
	var mongo mongoFailure
	var auth authError
	var dns *net.DNSError
	var op *net.OpError
	switch {
	case errors.As(err, &route), errors.As(err, &dns), errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.ENETDOWN):
		return StateUnreachable
	case errors.As(err, &mongo):
		return mongo.state()
	case errors.As(err, &auth):
		return StateAuth
	case errors.As(err, &op), errors.Is(err, context.DeadlineExceeded), errors.Is(err, syscall.ECONNREFUSED), errors.Is(err, syscall.ECONNRESET),
		strings.Contains(err.Error(), "ssh: rejected: connect failed"), strings.Contains(err.Error(), "EOF"),
		strings.Contains(err.Error(), "bad connection"), strings.Contains(err.Error(), "invalid connection"), strings.Contains(err.Error(), "i/o timeout"):
		return StateOffline
	default:
		return StateError
	}
}

// monitor is the collector of one database.
type monitor struct {
	m      *Manager
	in     Instance
	secret string
	cancel context.CancelFunc
	done   chan struct{}
	kick   chan struct{}

	mu       sync.Mutex // Guards status and eng.
	status   Status
	eng      engine
	failures int

	// Only the collector itself uses these.
	last        map[string]float64
	source      string
	lastAt      time.Time
	lastHost    *hostRaw
	slowAt      time.Time
	slowMetrics map[string]float64
	deadlocks   []measuredAt
	baseline    float64
	baselineAt  time.Time
	backupAt    time.Time
}

type measuredAt struct {
	at    time.Time
	value float64
}

func (w *monitor) run(ctx context.Context) {
	defer close(w.done)
	defer func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		if w.eng != nil {
			w.eng.close()
			w.eng = nil
		}
	}()
	for {
		w.collect(ctx)
		delay := time.Duration(w.in.IntervalSeconds) * time.Second
		if w.failures > 0 {
			// Sooner at first, then ever more rarely.
			delay = retryDelays[min(w.failures, len(retryDelays))-1]
		}
		w.mu.Lock()
		w.status.NextAttemptAt = stamp(time.Now().Add(delay))
		status := w.status
		w.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		w.m.publish(status)
		select {
		case <-ctx.Done():
			return
		case <-w.kick:
		case <-time.After(delay):
		}
	}
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (w *monitor) snapshot() Status {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.status
}

func (w *monitor) engine() (engine, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.eng == nil {
		eng, err := newEngine(w.in, w.secret, w.m.dialer(w.in))
		if err != nil {
			return nil, err
		}
		w.eng = eng
	}
	return w.eng, nil
}

func (w *monitor) collect(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, w.in.atLeast(collectTimeout))
	defer cancel()
	before := w.snapshot()
	st := blankStatus(w.in.ID)
	st.LastSuccessAt, st.SecretIn, st.Backup = before.LastSuccessAt, before.SecretIn, before.Backup
	now := time.Now()
	st.LastAttemptAt = stamp(now)
	r := &reading{Status: &st, counters: map[string]float64{}, slow: now.Sub(w.slowAt) >= slowEvery}

	// The machine is read along with the database: when one is gone, what the
	// other says still counts.
	type hostAnswer struct {
		raw     hostRaw
		metrics map[string]float64
		disks   []Filesystem
		err     error
	}
	host := make(chan hostAnswer, 1)
	go func() {
		a := hostAnswer{metrics: map[string]float64{}}
		switch w.in.HostSource {
		case HostServer, HostLocal:
			var out string
			if out, a.err = w.m.command(ctx, w.in, hostScript); a.err == nil {
				a.raw = parseHost(out, time.Now())
			}
		case HostPrometheus:
			a.disks, a.err = prometheusHost(ctx, w.in.PrometheusURL, w.in.PrometheusInstance, a.metrics)
		}
		host <- a
	}()

	eng, err := w.engine()
	if err == nil {
		started := time.Now()
		if err = eng.collect(ctx, r); err == nil {
			r.gauge("response_ms", float64(time.Since(started).Microseconds())/1000)
		}
	}
	if parent.Err() != nil {
		return
	}
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("the database did not answer in time")
			st.State = StateOffline
		} else {
			st.State = classify(err)
		}
		st.Problem = clip(err.Error())
		st.NeedsSecret = st.State == StateAuth && w.secret == ""
		// What was read before the failure is not a reading.
		clear(st.Metrics)
		clear(st.Notes)
		st.Version, st.DataDir, st.Replication = before.Version, before.DataDir, before.Replication
		w.failures++
		w.last = nil
		w.mu.Lock()
		if w.eng != nil {
			w.eng.close()
			w.eng = nil
		}
		w.mu.Unlock()
	} else {
		w.failures = 0
		st.State, st.LastSuccessAt = StateOnline, stamp(now)
		w.rates(r, now)
	}

	if h := <-host; h.err != nil {
		st.HostProblem = clip(h.err.Error())
	} else if w.in.HostSource == HostPrometheus {
		maps.Copy(st.Metrics, h.metrics)
		st.Filesystems = h.disks
	} else if w.in.HostSource != HostNone {
		st.Filesystems = append(st.Filesystems, hostMetrics(h.raw, w.lastHost, st.DataDir, st.Metrics)...)
		w.lastHost = &h.raw
	}
	w.workload(ctx, &st)
	w.noteNewDisks(&st, now)
	w.compareIO(&st, now)
	if now.Sub(w.backupAt) >= slowEvery {
		w.backupAt = now
		st.Backup = w.m.checkBackup(ctx, w.in, &st, st.Backup)
	}
	if st.Backup.State == BackupFailed {
		st.Metrics["backup_failed"] = 1
	} else if st.Backup.State == BackupOK {
		st.Metrics["backup_failed"] = 0
	}

	// Set even when nothing else is known, so that the alerts follow.
	st.Metrics["offline"], st.Metrics["connection_lost"] = 0, 0
	switch st.State {
	case StateOnline:
		st.Metrics["up"] = 1
	case StateOffline:
		st.Metrics["up"], st.Metrics["offline"] = 0, 1
	case StateUnreachable:
		// The database may well be up; that is not for this reading to say.
		delete(st.Metrics, "offline")
		st.Metrics["connection_lost"] = 1
	default:
		st.Metrics["connection_lost"] = 1
	}
	w.mu.Lock()
	w.status = st
	w.mu.Unlock()
	w.m.record(w.in, &st, now)
}

// rates turns the counters into figures per second.
func (w *monitor) rates(r *reading, now time.Time) {
	if r.slow {
		w.slowAt = now
		w.slowMetrics = map[string]float64{}
		for _, k := range []string{"size_bytes", "wal_bytes"} {
			if v, ok := r.Metrics[k]; ok {
				w.slowMetrics[k] = v
			}
		}
	} else {
		for k, v := range w.slowMetrics {
			if _, ok := r.Metrics[k]; !ok {
				r.Metrics[k] = v
			}
		}
	}
	if r.source != w.source {
		// Its counters are others.
		w.source, w.last = r.source, nil
	}
	last, seconds := w.last, now.Sub(w.lastAt).Seconds()
	w.last, w.lastAt = r.counters, now
	delta := func(name string) (float64, bool) {
		old, ok := last[name]
		v, ok2 := r.counters[name]
		// Less than before: the server restarted or its statistics were reset.
		return v - old, ok && ok2 && v >= old && seconds > 0
	}
	for counter, metric := range map[string]string{
		"queries": "qps", "transactions": "tps", "errors": "errors_ps", "rows_read": "rows_read_ps", "rows_written": "rows_written_ps",
		"db_rx": "db_rx_bps", "db_tx": "db_tx_bps", "wal": "wal_bps", "new_connections": "connections_ps",
		"reads": "reads_ps", "inserts": "inserts_ps", "updates": "updates_ps", "deletes": "deletes_ps",
	} {
		if d, ok := delta(counter); ok {
			r.Metrics[metric] = d / seconds
		}
	}
	if d, ok := delta("slow"); ok {
		r.Metrics["slow_queries"] = d / seconds * 60
	}
	if calls, ok := delta("timed_queries"); ok && calls > 0 {
		if ms, ok := delta("query_ms"); ok {
			r.Metrics["latency_ms"] = ms / calls
		}
	}
	hits, ok1 := delta("cache_hits")
	misses, ok2 := delta("cache_misses")
	if ok1 && ok2 && hits+misses > 0 {
		r.Metrics["cache_hit_pct"] = hits / (hits + misses) * 100
	} else if total := r.counters["cache_hits"] + r.counters["cache_misses"]; total > 0 {
		r.Metrics["cache_hit_pct"] = r.counters["cache_hits"] / total * 100
	}
	if d, ok := delta("deadlocks"); ok {
		// Over a span, or one deadlock would be an alert of a few seconds.
		w.deadlocks = append(w.deadlocks, measuredAt{now, d})
		w.deadlocks = slices.DeleteFunc(w.deadlocks, func(m measuredAt) bool { return now.Sub(m.at) > deadlockSpan })
		sum := 0.0
		for _, m := range w.deadlocks {
			sum += m.value
		}
		r.Metrics["deadlocks"] = sum
	}
	if n, ok := r.Metrics["connections"]; ok && r.Metrics["connections_max"] > 0 {
		r.Metrics["connections_pct"] = n / r.Metrics["connections_max"] * 100
	}
}

func (w *monitor) noteNewDisks(st *Status, now time.Time) {
	if len(st.Filesystems) == 0 || w.m.history == nil {
		return
	}
	names := make([]string, len(st.Filesystems))
	for i, fs := range st.Filesystems {
		names[i] = fs.Mount
	}
	seen, err := w.m.history.mounts(w.in.ID, names, now)
	if err != nil {
		return
	}
	first := now
	for _, at := range seen {
		if at.Before(first) {
			first = at
		}
	}
	for i := range st.Filesystems {
		at := seen[st.Filesystems[i].Mount]
		st.Filesystems[i].New = at.After(first.Add(time.Minute)) && now.Sub(at) < 24*time.Hour
	}
}

// compareIO relates the disk throughput to the average of the last day.
func (w *monitor) compareIO(st *Status, now time.Time) {
	read, ok := st.Metrics["disk_read_bps"]
	if !ok || w.m.history == nil {
		return
	}
	if now.Sub(w.baselineAt) > 10*time.Minute {
		w.baselineAt = now
		w.baseline = 0
		metrics, spans, err := w.m.history.summary(w.in.ID, now.Add(-rawRange-time.Hour), now, now)
		// Fewer than an hour's worth of averages says little.
		if err == nil && spans >= 12 {
			w.baseline = metrics["disk_read_bps"].Avg + metrics["disk_write_bps"].Avg
		}
	}
	if w.baseline > 0 {
		st.Metrics["disk_io_baseline"] = (read + st.Metrics["disk_write_bps"]) / w.baseline
	}
}

// workload adds what Kubernetes knows.
func (w *monitor) workload(ctx context.Context, st *Status) {
	if w.in.Route != RouteKubernetes || w.m.outside.Workload == nil {
		return
	}
	k, err := w.m.outside.Workload(ctx, w.in.KubeContext, w.in.KubeNamespace, w.in.KubeService)
	if err != nil {
		st.HostProblem = clip(err.Error())
		return
	}
	if w.in.HostSource == HostNone {
		if k.CPUPercent >= 0 {
			st.Metrics["cpu_pct"] = k.CPUPercent
		}
		if k.MemPercent >= 0 {
			st.Metrics["mem_pct"] = k.MemPercent
		}
		st.HostProblem = k.Problem
	}
	if k.Pods > 0 {
		st.Metrics["nodes_down"] = float64(k.Pods - k.Ready)
	}
	if op := k.Operator; op != nil {
		st.Replication.Kind = "CloudNativePG"
		st.Replication.Operated = w.in.KubeContext + "/" + w.in.KubeNamespace + "/" + op.Name
		st.Replication.Phase = op.Phase
		st.Metrics["nodes_down"] = float64(max(0, op.Instances-op.Ready))
		if st.Replication.Role == "primary" {
			st.Replication.Self = append(st.Replication.Self, op.Primary)
			for _, name := range op.Members {
				if name != op.Primary && !slices.ContainsFunc(st.Replication.Peers, func(p Peer) bool { return p.Name == name }) {
					st.Replication.Peers = append(st.Replication.Peers, Peer{Name: name, Role: "replica", State: "not replicating"})
				}
			}
		}
		if op.LastBackup != "" || op.LastFailedBackup != "" {
			st.Backup = operatorBackup(*op, w.in, time.Now())
		}
	}
}
