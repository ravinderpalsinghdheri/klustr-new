package databases

import (
	"context"
	"errors"
	"math"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/zalando/go-keyring"
)

var t0 = time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)

const hostOne = `cpu 100 0 100 700 100 0 0 0
mem MemTotal 1000 kB
mem MemAvailable 250 kB
uptime 5000.1
diskstat 8 0 sda 100 0 1000 200 50 0 2000 100 0 300 300
diskstat 8 1 sda1 100 0 1000 200 50 0 2000 100 0 300 300
diskstat 8 16 sdb 0 0 0 0 0 0 0 0 0 0 0
block sda
block sdb
block loop0
net eth0: 1000 1 0 0 0 0 0 0 5000 1 0 0 0 0 0 0
mount 25 1 8:1 / / rw,relatime
mount 26 1 8:16 / /var/lib/data\040base rw
df /dev/sda1 ext4 1000 700 200 78% /
df /dev/sdb xfs 2000 200 1800 10% /var/lib/data base
df tmpfs tmpfs 10 1 9 10% /tmp
`

const hostTwo = `cpu 150 0 150 780 120 0 0 0
mem MemTotal 1000 kB
mem MemAvailable 250 kB
uptime 5010.1
diskstat 8 0 sda 150 0 3000 300 100 0 6000 200 0 5300 300
diskstat 8 1 sda1 150 0 3000 300 100 0 6000 200 0 5300 300
diskstat 8 16 sdb 0 0 0 0 0 0 0 0 0 0 0
block sda
block sdb
mount 25 1 8:1 / / rw,relatime
mount 26 1 8:16 / /var/lib/data\040base rw
net eth0: 3000 1 0 0 0 0 0 0 9000 1 0 0 0 0 0 0
df /dev/sda1 ext4 1000 700 200 78% /
df /dev/sdb xfs 2000 200 1800 10% /var/lib/data base
`

func near(t *testing.T, what string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 0.01 {
		t.Errorf("%s = %v, want %v", what, got, want)
	}
}

func TestHostMetrics(t *testing.T) {
	one, two := parseHost(hostOne, t0), parseHost(hostTwo, t0.Add(10*time.Second))
	first := map[string]float64{}
	if fs := hostMetrics(one, nil, "", first); len(fs) != 2 {
		t.Fatalf("filesystems %+v", fs)
	}
	if _, ok := first["cpu_pct"]; ok {
		t.Error("one reading cannot tell the CPU usage")
	}
	near(t, "fullest disk", first["disk_pct"], 77.78)

	m := map[string]float64{}
	fs := hostMetrics(two, &one, "/var/lib/data base/main", m)
	near(t, "cpu", m["cpu_pct"], 50)
	near(t, "ram", m["mem_pct"], 75)
	near(t, "disk of the data", m["disk_pct"], 10)
	near(t, "read", m["disk_read_bps"], 2000*512/10)
	near(t, "write", m["disk_write_bps"], 4000*512/10)
	near(t, "iops", m["disk_read_iops"]+m["disk_write_iops"], 10)
	near(t, "latency", m["disk_latency_ms"], 2)
	near(t, "busy", m["disk_busy_pct"], 50)
	near(t, "received", m["net_rx_bps"], 200)
	if !fs[1].Data || fs[0].Data || fs[1].LatencyMS != nil || fs[0].LatencyMS == nil {
		t.Errorf("filesystems %+v", fs)
	}
	// After a reboot the counters start again.
	two.uptime = 3
	m = map[string]float64{}
	hostMetrics(two, &one, "", m)
	if _, ok := m["cpu_pct"]; ok {
		t.Error("figures across a reboot")
	}
}

func TestRedact(t *testing.T) {
	for in, want := range map[string]string{
		"SELECT * FROM u WHERE mail = 'a@b.c' AND id = 42": "SELECT * FROM u WHERE mail = ? AND id = ?",
		"SELECT 'it''s', 0xDEADbeef, $1":                   "SELECT ?, ?, $?",
		"DO $x$ secret $x$":                                "DO ?",
		"UPDATE u SET pw = 'cut off in the mid":            "UPDATE u SET pw = ?",
		"select  a\n from t1":                              "select a from t1",
	} {
		if got := redact(in, false); got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
	if got := redact(`SELECT "x y"`, true); got != "SELECT ?" {
		t.Error(got)
	}
	for in, want := range map[string]string{
		"ALTER ROLE a PASSWORD 'hunter2'":               "ALTER ROLE a PASSWORD ?",
		"requirepass hunter2":                           "requirepass ?",
		"password=hunter2 host=x":                       "password=? host=x",
		`FATAL: password authentication failed for "a"`: `FATAL: password authentication failed for "a"`,
	} {
		if got := maskSecrets(in); got != want {
			t.Errorf("maskSecrets(%q) = %q, want %q", in, got, want)
		}
	}
}

type alertLog struct {
	*alerter
	told []string
	in   Instance
	now  time.Time
}

func newAlertLog(rule Rule) *alertLog {
	l := &alertLog{in: Instance{ID: "db", Name: "orders"}, now: t0}
	l.alerter = &alerter{
		watch: map[alertKey]*watchState{}, mutes: map[string]time.Time{}, rules: []Rule{rule}, save: func(Alert) {},
		notify: func(a Alert, quiet bool) {
			if !quiet {
				l.told = append(l.told, a.State+" "+a.Severity)
			}
		},
	}
	return l
}

func (l *alertLog) read(after time.Duration, v float64) {
	l.now = l.now.Add(after)
	st := blankStatus("db")
	st.Metrics["cpu_pct"] = v
	l.evaluate(l.in, &st, l.now)
}

func (l *alertLog) want(t *testing.T, what string, alerts int, state string, told ...string) {
	t.Helper()
	got := l.list()
	if len(got) != alerts || alerts > 0 && got[0].State != state || !slices.Equal(l.told, told) {
		t.Fatalf("%s: %+v, told %q", what, got, l.told)
	}
}

func TestAlerts(t *testing.T) {
	rule := defaultRules()[2] // CPU 80/90 for two minutes.
	l := newAlertLog(rule)
	l.read(0, 85)
	l.read(time.Minute, 85)
	l.want(t, "too early", 0, "")
	l.read(time.Minute, 85)
	l.want(t, "warning", 1, AlertActive, "active warning")
	for range 5 {
		l.read(time.Minute, 86)
	}
	l.want(t, "one alert per problem", 1, AlertActive, "active warning")

	if err := l.acknowledge(l.list()[0].ID, l.now); err != nil {
		t.Fatal(err)
	}
	l.want(t, "acknowledged", 1, AlertAcknowledged, "active warning")
	l.read(time.Minute, 95)
	l.read(2*time.Minute, 95)
	l.want(t, "worse", 1, AlertActive, "active warning", "active critical")

	// Not knowing is no recovery.
	empty := blankStatus("db")
	l.evaluate(l.in, &empty, l.now.Add(time.Minute))
	l.read(2*time.Minute, 10)
	l.want(t, "one good reading", 1, AlertActive, "active warning", "active critical")
	l.read(time.Minute, 10)
	l.want(t, "recovered", 1, AlertResolved, "active warning", "active critical", "resolved critical")

	// Within the cooldown the same alert comes back, without a word.
	l.read(time.Minute, 85)
	l.read(2*time.Minute, 85)
	l.want(t, "came back", 1, AlertActive, "active warning", "active critical", "resolved critical")
	l.read(time.Minute, 10)
	l.read(time.Minute, 10)
	l.told = nil
	l.read(time.Hour, 85)
	l.read(2*time.Minute, 85)
	l.want(t, "a new one after the cooldown", 2, AlertActive, "active warning")
}

func TestDismissedAndMutedAlerts(t *testing.T) {
	rule := defaultRules()[2]
	rule.ForSeconds = 0
	l := newAlertLog(rule)
	l.read(0, 85)
	id := l.list()[0].ID
	if err := l.dismiss(id, l.now); err != nil {
		t.Fatal(err)
	}
	l.read(time.Minute, 85)
	l.want(t, "dismissed", 1, AlertResolved, "active warning")
	if l.dismiss(id, l.now) == nil {
		t.Error("resolved twice")
	}
	l.read(20*time.Minute, 85)
	l.want(t, "still wrong after the cooldown", 2, AlertActive, "active warning", "active warning")

	if err := l.mute(l.list()[0].ID, l.now.Add(time.Hour), l.now); err != nil {
		t.Fatal(err)
	}
	l.told = nil
	l.read(time.Minute, 95)
	l.want(t, "muted", 2, AlertActive)
	if l.list()[0].Severity != Critical {
		t.Error("a muted alert still follows the value")
	}
	l.drop(func(a *Alert) bool { return a.InstanceID == "db" }, l.now, "The database was removed")
	l.want(t, "removed", 2, AlertResolved)
}

func TestDiskAlertsPerFilesystem(t *testing.T) {
	rule := defaultRules()[4]
	rule.ForSeconds = 0
	l := newAlertLog(rule)
	st := blankStatus("db")
	st.Filesystems = []Filesystem{{Mount: "/", TotalBytes: 1, UsedPercent: 95}, {Mount: "/data", TotalBytes: 1, UsedPercent: 85}, {Mount: "/cd", TotalBytes: 1, UsedPercent: 100, ReadOnly: true}}
	l.evaluate(l.in, &st, t0)
	if got := l.list(); len(got) != 2 || got[0].Subject != "/data" || got[0].Severity != Warning || got[1].Severity != Critical {
		t.Fatalf("%+v", got)
	}
	st.Filesystems = st.Filesystems[:1]
	l.evaluate(l.in, &st, t0.Add(time.Minute))
	if got := l.list(); got[0].State != AlertResolved || got[1].State != AlertActive {
		t.Fatalf("after unmounting: %+v", got)
	}
}

func TestRuleValidate(t *testing.T) {
	good := Rule{Name: "x", Metric: "cpu_pct", Warning: limit(80), Critical: limit(90)}
	if err := good.validate(); err != nil {
		t.Error(err)
	}
	below := Rule{Name: "x", Metric: "cache_hit_pct", Below: true, Warning: limit(90), Critical: limit(80)}
	if err := below.validate(); err != nil {
		t.Error(err)
	}
	for _, r := range []Rule{{Metric: "a", Warning: limit(1)}, {Name: "x", Metric: "a"}, {Name: "x", Metric: "a", Warning: limit(90), Critical: limit(80)}} {
		if r.validate() == nil {
			t.Errorf("%+v was accepted", r)
		}
	}
}

func TestHistory(t *testing.T) {
	h, err := openHistory(filepath.Join(t.TempDir(), "h.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	start := t0.Add(-8 * 24 * time.Hour)
	for i := range 20 {
		if err := errors.Join(h.add("a", start.Add(time.Duration(i)*time.Minute), map[string]float64{"qps": 1}), h.add("a", t0.Add(time.Duration(i-20)*time.Minute), map[string]float64{"qps": float64(i), "up": 1})); err != nil {
			t.Fatal(err)
		}
	}
	metrics, samples, err := h.summary("a", t0.Add(-time.Hour), t0, t0)
	if err != nil || samples != 20 || metrics["qps"].Max != 19 || metrics["qps"].Avg != 9.5 || metrics["qps"].First != 0 || metrics["qps"].Last != 19 {
		t.Fatalf("%+v %d %v", metrics, samples, err)
	}
	if err := h.rollup([]string{"a"}, t0); err != nil {
		t.Fatal(err)
	}
	s, err := h.series("a", []string{"qps", "tps"}, t0.Add(-time.Hour), t0, t0, 60)
	if err != nil || len(s) != 2 || s[0].Metric != "qps" {
		t.Fatalf("%+v %v", s, err)
	}
	measured := 0
	for _, p := range s[0].Points {
		if p.Value != nil {
			measured++
		}
	}
	// An hour is drawn in steps of two minutes here.
	if measured != 10 {
		t.Errorf("%d points", measured)
	}
	// Longer periods come from the averages.
	s, err = h.series("a", []string{"qps"}, t0.Add(-7*24*time.Hour), t0, t0, 60)
	if err != nil || len(s) != 1 {
		t.Fatalf("%+v %v", s, err)
	}
	var old int
	if err := h.db.QueryRow(`SELECT COUNT(*) FROM samples WHERE ts < ?`, t0.Add(-rawKept).Unix()).Scan(&old); err != nil || old != 0 {
		t.Errorf("%d old samples stayed, %v", old, err)
	}
	if err := h.saveAlert(Alert{ID: "1", State: AlertActive, StartedAt: stamp(t0), started: t0}); err != nil {
		t.Fatal(err)
	}
	if a, err := h.alerts(); err != nil || len(a) != 1 || !a[0].started.Equal(t0) {
		t.Errorf("%+v %v", a, err)
	}
	h.forget("a")
	if _, samples, _ := h.summary("a", t0.Add(-time.Hour), t0, t0); samples != 0 {
		t.Error("a removed database left its readings")
	}
}

func TestNormalize(t *testing.T) {
	in, err := normalize(Instance{Engine: Postgres, Host: " db1 ", User: "mon", Tags: []string{" a ", "", "a"}})
	if err != nil {
		t.Fatal(err)
	}
	if in.Host != "db1" || in.Name != "db1" || in.Port != 5432 || in.Route != RouteDirect || in.TLS != TLSOff || in.IntervalSeconds != defaultInterval || !slices.Equal(in.Tags, []string{"a"}) {
		t.Errorf("%+v", in)
	}
	for name, bad := range map[string]Instance{
		"engine":     {Engine: "oracle", Host: "a", User: "u"},
		"no host":    {Engine: Redis},
		"port":       {Engine: Redis, Host: "a", Port: 70000},
		"ssh server": {Engine: Redis, Host: "a", Route: RouteSSH},
		"service":    {Engine: Redis, Route: RouteKubernetes, KubeContext: "c"},
		"interval":   {Engine: Redis, Host: "a", IntervalSeconds: 1},
		"folder":     {Engine: Redis, Host: "a", HostSource: HostLocal, BackupSource: BackupFolder, BackupPath: "relative"},
	} {
		if _, err := normalize(bad); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

// A database nothing listens for, so that tests need no server.
func closedPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 200 {
		if ok() {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("waited in vain for " + what)
}

func TestManagerKeepsSecretsOutOfTheFile(t *testing.T) {
	keyring.MockInit()
	dir := t.TempDir()
	m := newManager(dir, Outside{}, Events{Status: func(Status) {}, Alert: func(Alert, bool) {}})
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer m.Shutdown()
	password := "hunter2"
	in, err := m.Save(Instance{Name: "a", Engine: Redis, Host: "127.0.0.1", Port: closedPort(t)}, &password)
	if err != nil {
		t.Fatal(err)
	}
	files, _ := os.ReadDir(dir)
	for _, f := range files {
		raw, _ := os.ReadFile(filepath.Join(dir, f.Name()))
		if strings.Contains(string(raw), password) {
			t.Errorf("%s holds the password", f.Name())
		}
	}
	if raw, _ := os.Stat(filepath.Join(dir, "databases.json")); raw.Mode().Perm() != 0o600 {
		t.Error(raw.Mode())
	}
	if got, err := keyringGet(in.ID); err != nil || got != password {
		t.Errorf("keyring: %q %v", got, err)
	}
	waitFor(t, "the state offline", func() bool { return m.Statuses()[0].State == StateOffline })
	// Saving without a password keeps the old one.
	in.Name = "b"
	if _, err := m.Save(in, nil); err != nil || m.secrets.memory[in.ID] != password {
		t.Errorf("%v", err)
	}
	if err := m.Remove(in.ID); err != nil || len(m.List()) != 0 {
		t.Fatal(err)
	}
	waitFor(t, "the keyring to forget", func() bool { _, err := keyringGet(in.ID); return err != nil })
}

func TestPausedDatabaseIsLeftAlone(t *testing.T) {
	keyring.MockInit()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	touched := make(chan struct{}, 1)
	go func() {
		if c, err := l.Accept(); err == nil {
			_ = c.Close()
			touched <- struct{}{}
		}
	}()
	m := newManager(t.TempDir(), Outside{}, Events{Status: func(Status) {}, Alert: func(Alert, bool) {}})
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer m.Shutdown()
	if _, err := m.Save(Instance{Engine: Redis, Host: "127.0.0.1", Port: l.Addr().(*net.TCPAddr).Port, Paused: true}, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-touched:
		t.Error("a paused database was contacted")
	case <-time.After(300 * time.Millisecond):
	}
	if st := m.Statuses()[0]; st.State != StatePaused {
		t.Error(st.State)
	}
}

func TestBackups(t *testing.T) {
	in := Instance{BackupMaxAgeHours: 26}
	files := parseBackupFiles("1798365600.5 2048 daily/a b.dump\n1798279200 0 old.dump\n")
	if len(files) != 2 || files[0].Name != "daily/a b.dump" || files[0].Bytes != 2048 || files[1].Problem == "" {
		t.Fatalf("%+v", files)
	}
	at := files[0].finished
	if b := judgeBackup(Backup{Files: files}, in, at.Add(time.Hour)); b.State != BackupOK {
		t.Errorf("%+v", b)
	}
	if b := judgeBackup(Backup{Files: files}, in, at.Add(27*time.Hour)); b.State != BackupFailed {
		t.Errorf("overdue: %+v", b)
	}
	if b := judgeBackup(Backup{}, in, at); b.State != BackupFailed {
		t.Errorf("none: %+v", b)
	}
	files, _, err := parsePgBackRest(`[{"name":"main","backup":[{"label":"1F","type":"full","timestamp":{"start":10,"stop":70},"info":{"size":5}},{"label":"2I","type":"incr","error":true,"timestamp":{"start":80,"stop":90}}]}]`, "main")
	if err != nil || len(files) != 2 || files[0].Name != "2I" || files[0].Problem == "" || files[1].Seconds != 60 {
		t.Errorf("%+v %v", files, err)
	}
	if _, _, err := parsePgBackRest(`[]`, "main"); err == nil {
		t.Error("an unknown stanza was accepted")
	}
	op := OperatorCluster{Name: "shop", LastBackup: stamp(t0), LastFailedBackup: stamp(t0.Add(time.Hour))}
	if b := operatorBackup(op, in, t0.Add(2*time.Hour)); b.State != BackupFailed {
		t.Errorf("%+v", b)
	}
}

func node(id, engine, role, kind, key string, port int) member {
	st := blankStatus(id)
	st.State, st.Health = StateOnline, HealthHealthy
	st.Replication.Role, st.Replication.Kind, st.Replication.Key = role, kind, key
	return member{Instance{ID: id, Name: id, Engine: engine, Host: "10.0.0." + id[len(id)-1:], Port: port, Route: RouteDirect}, st}
}

func TestClusters(t *testing.T) {
	p, r, alone := node("pg1", Postgres, "primary", "Streaming replication", "sys1", 5432), node("pg2", Postgres, "replica", "Streaming replication", "sys1", 5432), node("pg3", Postgres, "standalone", "", "sys2", 5432)
	p.st.Replication.Mode = "asynchronous"
	p.st.Replication.Peers = []Peer{{Name: "x", Addr: "10.0.0.2", Role: "replica", State: "streaming", Healthy: true, LagSeconds: limit(2)}, {Name: "y", Addr: "10.0.0.9", Role: "replica", State: "streaming", Healthy: true}}
	r.st.Replication.Upstream = "10.0.0.1:5432"
	r.st.Metrics["replication_lag_s"] = 3
	cs := groupClusters([]member{alone, r, p})
	if len(cs) != 1 {
		t.Fatalf("%+v", cs)
	}
	c := cs[0]
	if len(c.Nodes) != 3 || c.Name != "pg1" || c.Health != HealthHealthy || !c.FailoverReady || c.Metrics["replication_lag_s"] != 3 || c.Nodes[1].Upstream != "pg1" || c.Nodes[2].InstanceID != "" {
		t.Errorf("%+v", c)
	}
	p.st.State, p.st.Health = StateOffline, HealthOffline
	if c := groupClusters([]member{r, p})[0]; c.Health != Critical {
		t.Errorf("without its primary: %+v", c)
	}
	alone.in.Cluster, r.in.Cluster = "Shop", "shop"
	if cs := groupClusters([]member{alone, r}); len(cs) != 1 || !strings.EqualFold(cs[0].Name, "shop") {
		t.Errorf("by name: %+v", cs)
	}
}

func TestReplicaBehindNATCountsOnce(t *testing.T) {
	p, r := node("my1", MySQL, "primary", "Binary log replication", "m", 3306), node("my2", MySQL, "replica", "Binary log replication", "m", 3306)
	p.st.Replication.Peers = []Peer{{Name: "172.18.0.1", Addr: "172.18.0.1", Role: "replica", Healthy: true, Detail: addressOnly}}
	r.st.Replication.Upstream = "my1.internal:3306"
	if c := groupClusters([]member{p, r})[0]; len(c.Nodes) != 2 || c.Nodes[1].Upstream != "my1" {
		t.Errorf("%+v", c.Nodes)
	}
	if c := groupClusters([]member{p})[0]; len(c.Nodes) != 2 {
		t.Errorf("a replica that is not monitored: %+v", c.Nodes)
	}
}

func TestOperatedClusterGroupsWithoutSignIn(t *testing.T) {
	rw, ro := node("shop1", Postgres, "", "CloudNativePG", "", 5432), node("shop2", Postgres, "", "CloudNativePG", "", 5432)
	rw.st.Replication.Operated, ro.st.Replication.Operated = "c/data/shop", "c/data/shop"
	if cs := groupClusters([]member{rw, ro}); len(cs) != 1 || cs[0].Name != "shop" {
		t.Errorf("%+v", cs)
	}
}

func TestGaleraAndClickHouseFailover(t *testing.T) {
	g := []member{node("g1", MariaDB, "node", "Galera Cluster", "u", 3306), node("g2", MariaDB, "node", "Galera Cluster", "u", 3306), node("g3", MariaDB, "node", "Galera Cluster", "u", 3306)}
	if c := groupClusters(g)[0]; !c.FailoverReady {
		t.Errorf("%+v", c)
	}
	if c := groupClusters(g[:2])[0]; c.FailoverReady {
		t.Error("two nodes have no majority left after one goes")
	}
	ch := []member{node("c1", ClickHouse, "node", "ClickHouse cluster", "p", 8123), node("c2", ClickHouse, "node", "ClickHouse cluster", "p", 8123)}
	ch[0].st.Replication.Mode, ch[1].st.Replication.Mode = "shard 1, replica 1", "shard 2, replica 1"
	if c := groupClusters(ch)[0]; c.FailoverReady || !strings.HasPrefix(c.Failover, "Shard 1") {
		t.Errorf("%+v", c)
	}
}

func TestRedisParsers(t *testing.T) {
	info := parseInfo("# Server\r\nredis_version:7.4\r\nslave0:ip=10.0.0.2,port=6379,state=online,offset=5,lag=1\r\n")
	if info["redis_version"] != "7.4" || fields(info["slave0"])["ip"] != "10.0.0.2" {
		t.Error(info)
	}
	if nodes := parseClusterNodes("a1 10.0.0.1:7000@17000 myself,master - 0 0 1 connected 0-5460\nb2 10.0.0.2:7000@17000 slave,fail a1 0 0 1 connected\n"); len(nodes) != 2 {
		t.Errorf("%+v", nodes)
	}
}

func TestLogLines(t *testing.T) {
	l := parseLine("2026-12-27 10:00:00.123 UTC [1] ERROR:  duplicate key", Postgres)
	if l.Time != "2026-12-27T10:00:00.123Z" || l.Severity != SeverityError || l.Text != "[1] ERROR:  duplicate key" {
		t.Errorf("%+v", l)
	}
	l = parseLine(`{"level":"info","ts":"x","msg":"record","record":{"error_severity":"FATAL","message":"gone","detail":"now"}}`, Postgres)
	if l.Severity != SeverityError || l.Text != "FATAL: gone now" {
		t.Errorf("%+v", l)
	}
	if l := parseLine("1:M 27 Dec 2026 01:02:03.456 # low memory", Redis); l.Severity != SeverityWarning || l.Time == "" {
		t.Errorf("%+v", l)
	}
}

func TestDeadlineConn(t *testing.T) {
	a, b := net.Pipe()
	defer b.Close()
	// Without the deadlines a pipe would bring of its own.
	c := withDeadlines(struct{ net.Conn }{a})
	_ = c.SetReadDeadline(time.Now().Add(20 * time.Millisecond))
	// It passes while nobody reads, and a pooled connection survives that.
	time.Sleep(40 * time.Millisecond)
	_ = c.SetReadDeadline(time.Now().Add(time.Minute))
	go func() { _, _ = b.Write([]byte("x")) }()
	buf := make([]byte, 4)
	if n, err := c.Read(buf); n != 1 || err != nil {
		t.Fatal(n, err)
	}
	time.AfterFunc(20*time.Millisecond, func() { _ = c.SetDeadline(time.Unix(1, 0)) })
	if _, err := c.Read(buf); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("moving the deadline ends a read: %v", err)
	}
}

func TestShellQuote(t *testing.T) {
	if got := shellQuote("/a b'; rm -rf /"); got != `'/a b'\''; rm -rf /'` {
		t.Error(got)
	}
}
