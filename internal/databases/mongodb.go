package databases

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

const (
	mongoSet     = "MongoDB replica set"
	mongoSharded = "MongoDB sharded cluster"
	mongoDenied  = "Needs the role clusterMonitor."
)

type mongoEngine struct {
	in     Instance
	client *mongo.Client
	dialer *mongoDialer
	setID  string
}

// mongoDialer tells at once that it failed, and why. The driver would go on
// trying and then only say that it found no server.
type mongoDialer struct {
	dial dialFunc
	mu   sync.Mutex
	last error
	stop context.CancelFunc
}

func (d *mongoDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	conn, err := d.dial(ctx, network, addr)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.last = err
	if err != nil && d.stop != nil {
		d.stop()
	}
	return conn, err
}

func newMongoDB(in Instance, secret string, dial dialFunc) (engine, error) {
	d := &mongoDialer{dial: dial}
	// Direct, or the driver would move on to the other members by itself.
	o := options.Client().SetHosts([]string{in.address()}).SetDirect(true).SetDialer(d).SetAppName(appName).SetTLSConfig(in.tlsConfig()).
		SetMaxPoolSize(2).SetConnectTimeout(dialTimeout).SetServerSelectionTimeout(dialTimeout).SetServerMonitoringMode("poll").SetHeartbeatInterval(30 * time.Second).
		SetRetryReads(false).SetRetryWrites(false)
	if in.User != "" {
		o.SetAuth(options.Credential{Username: in.User, Password: secret, PasswordSet: true, AuthSource: cmp.Or(in.Database, "admin")})
	}
	client, err := mongo.Connect(o)
	if err != nil {
		return nil, err
	}
	return &mongoEngine{in: in, client: client, dialer: d}, nil
}

func (e *mongoEngine) close() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = e.client.Disconnect(ctx)
}

func mongoCode(err error) int32 {
	var c mongo.CommandError
	if errors.As(err, &c) {
		return c.Code
	}
	return 0
}

func (e *mongoEngine) problem(err error) error {
	text := err.Error()
	switch {
	case mongoCode(err) == 13 && e.in.User == "":
		return authError{errors.New("the server asks for a user name and a password")}
	case mongoCode(err) == 18, strings.Contains(text, "AuthenticationFailed"), strings.Contains(text, "unable to authenticate"):
		return authError{errors.New("the user name or password is wrong")}
	}
	e.dialer.mu.Lock()
	last := e.dialer.last
	e.dialer.mu.Unlock()
	if last != nil && mongoCode(err) == 0 {
		return last
	}
	if _, why, ok := strings.Cut(text, "Last error: "); ok {
		why, _, _ = strings.Cut(why, " }")
		return errors.New(why)
	}
	return err
}

// run sends one command. The driver hands the deadline on to the server. Only reading ones are used in this file.
func (e *mongoEngine) run(ctx context.Context, db string, command ...bson.E) (bson.Raw, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	e.dialer.mu.Lock()
	last := e.dialer.last
	e.dialer.stop = cancel
	e.dialer.mu.Unlock()
	if last != nil {
		return nil, last
	}
	raw, err := e.client.Database(db).RunCommand(ctx, bson.D(command)).Raw()
	if err != nil {
		return nil, e.problem(err)
	}
	return raw, nil
}

func (e *mongoEngine) aggregate(ctx context.Context, db string, from any, stages ...bson.D) ([]bson.Raw, error) {
	raw, err := e.run(ctx, db, bson.E{Key: "aggregate", Value: from}, bson.E{Key: "pipeline", Value: stages}, bson.E{Key: "cursor", Value: bson.D{{Key: "batchSize", Value: 1000}}})
	if err != nil {
		return nil, err
	}
	var out struct {
		Cursor struct {
			FirstBatch []bson.Raw `bson:"firstBatch"`
		} `bson:"cursor"`
	}
	err = bson.Unmarshal(raw, &out)
	return out.Cursor.FirstBatch, err
}

func mongoNumber(raw bson.Raw, path ...string) (float64, bool) {
	v, err := raw.LookupErr(path...)
	if err != nil {
		return 0, false
	}
	return v.AsFloat64OK()
}

func mongoValue(raw bson.Raw, path ...string) float64 {
	v, _ := mongoNumber(raw, path...)
	return v
}

func mongoText(raw bson.Raw, path ...string) string {
	v, err := raw.LookupErr(path...)
	if err != nil {
		return ""
	}
	s, _ := v.StringValueOK()
	return s
}

type mongoHello struct {
	SetName   string   `bson:"setName"`
	Me        string   `bson:"me"`
	Primary   string   `bson:"primary"`
	Hosts     []string `bson:"hosts"`
	Passives  []string `bson:"passives"`
	Arbiters  []string `bson:"arbiters"`
	Msg       string   `bson:"msg"`
	Writable  bool     `bson:"isWritablePrimary"`
	Secondary bool     `bson:"secondary"`
	Arbiter   bool     `bson:"arbiterOnly"`
}

func (h mongoHello) router() bool { return h.Msg == "isdbgrid" }

func (e *mongoEngine) hello(ctx context.Context) (mongoHello, error) {
	var h mongoHello
	raw, err := e.run(ctx, "admin", bson.E{Key: "hello", Value: 1})
	if err == nil {
		err = bson.Unmarshal(raw, &h)
	}
	return h, err
}

func (e *mongoEngine) collect(ctx context.Context, r *reading) error {
	h, err := e.hello(ctx)
	if err != nil {
		return err
	}
	if raw, err := e.run(ctx, "admin", bson.E{Key: "buildInfo", Value: 1}); err == nil {
		r.Version = mongoText(raw, "version")
	}
	why := mongoDenied
	if h.Arbiter {
		why = "An arbiter holds no data, and so no accounts to sign in with."
	}
	status, err := e.run(ctx, "admin", bson.E{Key: "serverStatus", Value: 1})
	switch {
	case mongoCode(err) == 13 || err != nil && h.Arbiter:
		for _, k := range []string{"connections", "qps", "latency_ms", "cache_hit_pct", "uptime_s", "errors_ps", "rows_read_ps", "rows_written_ps"} {
			r.note(k, why)
		}
	case err != nil:
		return err
	default:
		mongoStatus(r, status)
	}
	r.note("slow_queries", "MongoDB does not count slow queries. Its log lists them.")
	r.note("deadlocks", "MongoDB does not count deadlocks. It retries or aborts on a conflict.")
	if ops, err := e.operations(ctx, false); err == nil {
		query, tx := 0.0, 0.0
		for _, op := range ops {
			if op.Active && !op.standing() {
				query = max(query, op.Micros/1e6)
			}
			tx = max(tx, op.Transaction.Open/1e6)
		}
		r.gauge("longest_query_s", query)
		r.gauge("longest_tx_s", tx)
	} else {
		r.note("longest_query_s", why)
	}
	if raw, err := e.run(ctx, "admin", bson.E{Key: "getCmdLineOpts", Value: 1}); err == nil && !h.router() {
		r.DataDir = cmp.Or(mongoText(raw, "parsed", "storage", "dbPath"), "/data/db")
	}
	if r.slow {
		if raw, err := e.run(ctx, "admin", bson.E{Key: "listDatabases", Value: 1}); err == nil && mongoValue(raw, "totalSize") > 0 {
			r.gauge("size_bytes", mongoValue(raw, "totalSize"))
		} else {
			r.note("size_bytes", mongoDenied)
		}
		if h.SetName != "" {
			if stats, err := e.collStats(ctx, "local", "oplog.rs"); err == nil {
				r.gauge("wal_bytes", mongoValue(stats, "storageStats", "storageSize"))
			}
		}
	}
	if raw, err := e.run(ctx, "admin", bson.E{Key: "listDatabases", Value: 1}, bson.E{Key: "nameOnly", Value: true}); err == nil {
		// Without the right the list is empty, not refused: admin always exists.
		if list, err := raw.Lookup("databases").Array().Values(); err == nil && len(list) > 0 {
			r.gauge("databases", float64(len(list)))
		}
	}
	rep := &r.Replication
	rep.Role = "standalone"
	if host := mongoText(status, "host"); host != "" {
		if _, _, err := net.SplitHostPort(host); err != nil {
			host = net.JoinHostPort(host, "27017")
		}
		rep.Self = append(rep.Self, host)
	}
	if h.router() {
		e.shards(ctx, r, status)
	} else if h.SetName != "" {
		e.replicaSet(ctx, r, h)
	}
	return nil
}

func mongoStatus(r *reading, s bson.Raw) {
	gauge := func(name string, scale float64, path ...string) {
		if v, ok := mongoNumber(s, path...); ok {
			r.gauge(name, v*scale)
		}
	}
	// A sum is only known when all of it is.
	counter := func(name string, scale float64, paths ...[]string) {
		sum := 0.0
		for _, path := range paths {
			v, ok := mongoNumber(s, path...)
			if !ok {
				return
			}
			sum += v
		}
		r.counter(name, sum*scale)
	}
	gauge("uptime_s", 1, "uptime")
	gauge("connections", 1, "connections", "current")
	if left, ok := mongoNumber(s, "connections", "available"); ok {
		r.gauge("connections_max", mongoValue(s, "connections", "current")+left)
	}
	if active, ok := mongoNumber(s, "connections", "active"); ok {
		r.gauge("connections_active", active)
		r.gauge("connections_idle", max(0, mongoValue(s, "connections", "current")-active))
	}
	gauge("blocked", 1, "globalLock", "currentQueue", "total")
	gauge("engine_mem_bytes", 1<<20, "mem", "resident")
	counter("new_connections", 1, []string{"connections", "totalCreated"})
	counter("queries", 1, []string{"opcounters", "insert"}, []string{"opcounters", "query"}, []string{"opcounters", "update"}, []string{"opcounters", "delete"}, []string{"opcounters", "getmore"}, []string{"opcounters", "command"})
	counter("query_ms", 1e-3, []string{"opLatencies", "reads", "latency"}, []string{"opLatencies", "writes", "latency"})
	counter("timed_queries", 1, []string{"opLatencies", "reads", "ops"}, []string{"opLatencies", "writes", "ops"})
	counter("transactions", 1, []string{"transactions", "totalCommitted"})
	counter("errors", 1, []string{"asserts", "user"})
	counter("rows_read", 1, []string{"metrics", "document", "returned"})
	counter("rows_written", 1, []string{"metrics", "document", "inserted"}, []string{"metrics", "document", "updated"}, []string{"metrics", "document", "deleted"})
	counter("db_rx", 1, []string{"network", "bytesIn"})
	counter("db_tx", 1, []string{"network", "bytesOut"})
	asked, ok1 := mongoNumber(s, "wiredTiger", "cache", "pages requested from the cache")
	read, ok2 := mongoNumber(s, "wiredTiger", "cache", "pages read into cache")
	if ok1 && ok2 {
		r.counter("cache_hits", max(0, asked-read))
		r.counter("cache_misses", read)
	} else {
		r.note("cache_hit_pct", "Only a server with the WiredTiger engine reports it.")
	}
}

type mongoMember struct {
	Name    string    `bson:"name"`
	Health  float64   `bson:"health"`
	State   string    `bson:"stateStr"`
	Applied time.Time `bson:"optimeDate"`
	Self    bool      `bson:"self"`
	Source  string    `bson:"syncSourceHost"`
	Message string    `bson:"lastHeartbeatMessage"`
}

func (m mongoMember) role() string {
	switch m.State {
	case "PRIMARY":
		return "primary"
	case "ARBITER":
		return "arbiter"
	default:
		return "replica"
	}
}

func (m mongoMember) healthy() bool {
	return m.Health == 1 && slices.Contains([]string{"PRIMARY", "SECONDARY", "ARBITER"}, m.State)
}

func (e *mongoEngine) members(ctx context.Context) ([]mongoMember, error) {
	raw, err := e.run(ctx, "admin", bson.E{Key: "replSetGetStatus", Value: 1})
	if err != nil {
		return nil, err
	}
	var out struct {
		Members []mongoMember `bson:"members"`
	}
	err = bson.Unmarshal(raw, &out)
	return out.Members, err
}

func (e *mongoEngine) replicaSet(ctx context.Context, r *reading, h mongoHello) {
	rep := &r.Replication
	rep.Kind, rep.Mode = mongoSet, "automatic failover"
	if h.Me != "" && !slices.Contains(rep.Self, h.Me) {
		rep.Self = append(rep.Self, h.Me)
	}
	switch {
	case h.Writable:
		rep.Role = "primary"
	case h.Arbiter:
		rep.Role = "arbiter"
	default:
		rep.Role, rep.Upstream = "replica", h.Primary
	}
	// The name alone is often the same, such as rs0.
	if e.setID == "" {
		if raw, err := e.run(ctx, "admin", bson.E{Key: "replSetGetConfig", Value: 1}); err == nil {
			if id, ok := raw.Lookup("config", "settings", "replicaSetId").ObjectIDOK(); ok {
				e.setID = id.Hex()
			}
		}
	}
	if e.setID != "" {
		rep.Key = "mongodb-" + e.setID
	}
	members, err := e.members(ctx)
	if err != nil {
		r.note("replication_lag_s", mongoDenied)
		rep.Problem = mongoDenied
		if mongoCode(err) != 13 {
			rep.Problem = clip(err.Error())
		}
		for role, hosts := range map[string][]string{"replica": append(slices.Clone(h.Hosts), h.Passives...), "arbiter": h.Arbiters} {
			for _, host := range hosts {
				if host == h.Me {
					continue
				}
				p := Peer{Name: host, Addr: host, Role: role, State: "unknown", Healthy: true}
				if host == h.Primary {
					p.Role = "primary"
				}
				rep.Peers = append(rep.Peers, p)
			}
		}
		slices.SortFunc(rep.Peers, func(a, b Peer) int { return cmp.Compare(a.Addr, b.Addr) })
		if h.Arbiter {
			rep.Problem = ""
		}
		return
	}
	mongoReplication(r, members)
}

func mongoReplication(r *reading, members []mongoMember) {
	rep := &r.Replication
	var newest time.Time
	for _, m := range members {
		if m.role() == "primary" && m.healthy() {
			newest = m.Applied
		}
	}
	down, broken := 0.0, 0.0
	for _, m := range members {
		var lag *float64
		if m.role() == "replica" && m.healthy() && !newest.IsZero() && !m.Applied.IsZero() {
			lag = limit(max(0, newest.Sub(m.Applied).Seconds()))
		}
		if m.Self {
			if !m.healthy() {
				broken, rep.Problem = 1, "This member is in the state "+m.State+"."
			}
			if lag != nil {
				r.gauge("replication_lag_s", *lag)
			}
			if m.Source != "" {
				rep.Upstream = m.Source
			}
			continue
		}
		p := Peer{Name: m.Name, Addr: m.Name, Role: m.role(), State: strings.ToLower(m.State), Healthy: m.healthy(), LagSeconds: lag}
		if !p.Healthy {
			down++
			p.State = cmp.Or(p.State, "down")
		}
		if m.role() == "replica" && m.Source != "" {
			p.Detail = "replica of " + m.Source
		}
		rep.Peers = append(rep.Peers, p)
		if lag != nil && rep.Role == "primary" {
			r.gauge("replication_lag_s", max(r.Metrics["replication_lag_s"], *lag))
		}
	}
	if newest.IsZero() {
		broken, rep.Problem = 1, "The replica set has no primary."
	}
	r.gauge("nodes_down", down)
	r.gauge("replication_broken", broken)
}

// shards reads what a mongos knows of the servers behind it.
func (e *mongoEngine) shards(ctx context.Context, r *reading, status bson.Raw) {
	rep := &r.Replication
	rep.Kind, rep.Role, rep.Mode = mongoSharded, "router", "automatic failover"
	raw, err := e.run(ctx, "admin", bson.E{Key: "connPoolStats", Value: 1})
	if err != nil {
		rep.Problem = mongoDenied
		if mongoCode(err) != 13 {
			rep.Problem = clip(err.Error())
		}
		return
	}
	config, _, _ := strings.Cut(mongoText(status, "sharding", "configsvrConnectionString"), "/")
	peers, down, err := mongoShards(raw, config)
	if err != nil {
		rep.Problem = clip(err.Error())
		return
	}
	rep.Peers = peers
	r.gauge("nodes_down", down)
}

func mongoShards(raw bson.Raw, config string) ([]Peer, float64, error) {
	var pools struct {
		Sets map[string]struct {
			Hosts []struct {
				Addr      string `bson:"addr"`
				OK        bool   `bson:"ok"`
				Primary   bool   `bson:"ismaster"`
				Secondary bool   `bson:"secondary"`
			} `bson:"hosts"`
		} `bson:"replicaSets"`
	}
	if err := bson.Unmarshal(raw, &pools); err != nil {
		return nil, 0, err
	}
	peers, down := []Peer{}, 0.0
	for name, set := range pools.Sets {
		label, primary := "shard "+name, ""
		if name == config {
			label = "config servers"
		}
		for _, host := range set.Hosts {
			if host.Primary {
				primary = host.Addr
			}
		}
		for _, host := range set.Hosts {
			p := Peer{Name: host.Addr, Addr: host.Addr, Role: "replica", State: "up", Healthy: host.OK, Detail: label}
			if host.Primary {
				p.Role = "primary"
			} else if primary != "" {
				p.Detail = "replica of " + primary
			}
			if !p.Healthy {
				p.State = "down"
				down++
			}
			peers = append(peers, p)
		}
	}
	slices.SortFunc(peers, func(a, b Peer) int { return cmp.Compare(a.Addr, b.Addr) })
	return peers, down, nil
}

type mongoOp struct {
	ID      any     `bson:"opid"`
	Desc    string  `bson:"desc"`
	Active  bool    `bson:"active"`
	App     string  `bson:"appName"`
	Client  string  `bson:"client"`
	Routed  string  `bson:"client_s"`
	Kind    string  `bson:"op"`
	NS      string  `bson:"ns"`
	Micros  float64 `bson:"microsecs_running"`
	Waiting bool    `bson:"waitingForLock"`
	Plan    string  `bson:"planSummary"`
	Command bson.D  `bson:"command"`
	Users   []struct {
		User string `bson:"user"`
	} `bson:"effectiveUsers"`
	Transaction struct {
		Open float64 `bson:"timeOpenMicros"`
	} `bson:"transaction"`
}

// standing is an operation that waits by design: a driver watching the
// topology, or a member tailing the oplog.
func (o mongoOp) standing() bool {
	if o.NS == "local.oplog.rs" || o.Kind == "none" || o.Desc != "" && !strings.HasPrefix(o.Desc, "conn") {
		return true
	}
	return len(o.Command) > 0 && slices.Contains([]string{"hello", "isMaster", "ismaster", "replSetUpdatePosition"}, o.Command[0].Key)
}

func (e *mongoEngine) operations(ctx context.Context, idle bool) ([]mongoOp, error) {
	rows, err := e.aggregate(ctx, "admin", 1,
		bson.D{{Key: "$currentOp", Value: bson.D{{Key: "allUsers", Value: true}, {Key: "idleConnections", Value: idle}}}},
		bson.D{{Key: "$match", Value: bson.D{{Key: "appName", Value: bson.D{{Key: "$ne", Value: appName}}}}}},
		bson.D{{Key: "$limit", Value: 500}})
	if err != nil {
		return nil, err
	}
	out := []mongoOp{}
	for _, row := range rows {
		var op mongoOp
		if err := bson.Unmarshal(row, &op); err != nil {
			return nil, err
		}
		op.Client = cmp.Or(op.Client, op.Routed)
		out = append(out, op)
	}
	return out, nil
}

func (e *mongoEngine) collStats(ctx context.Context, db, name string) (bson.Raw, error) {
	rows, err := e.aggregate(ctx, db, name, bson.D{{Key: "$collStats", Value: bson.D{{Key: "storageStats", Value: bson.D{}}}}})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errors.New("no statistics")
	}
	return rows[0], nil
}

// Fields of a command that say nothing about the query.
var mongoNoise = map[string]bool{
	"lsid": true, "$db": true, "$clusterTime": true, "$readPreference": true, "txnNumber": true, "autocommit": true, "startTransaction": true, "maxTimeMS": true,
	"cursor": true, "readConcern": true, "writeConcern": true, "apiVersion": true, "$configServerState": true, "$configTime": true, "$topologyTime": true,
	"clientOperationKey": true, "shardVersion": true, "databaseVersion": true, "mayBypassWriteBlocking": true, "runtimeConstants": true, "signature": true, "ordered": true,
}

// mongoCommand shows a command by the names of its fields. Every value but the
// name of the collection becomes a question mark.
func mongoCommand(command bson.D) string {
	parts := []string{}
	for i, f := range command {
		if mongoNoise[f.Key] {
			continue
		}
		if name, ok := f.Value.(string); ok && (i == 0 || f.Key == "collection" && command[0].Key == "getMore") {
			parts = append(parts, f.Key+": "+strconv.Quote(name))
			continue
		}
		parts = append(parts, f.Key+": "+mongoShape(f.Value, f.Key == "pipeline"))
	}
	if len(parts) == 0 {
		return ""
	}
	return clip("{ " + strings.Join(parts, ", ") + " }")
}

func mongoShape(v any, all bool) string {
	switch v := v.(type) {
	case bson.D:
		if len(v) == 0 {
			return "{}"
		}
		parts := []string{}
		for _, f := range v {
			parts = append(parts, f.Key+": "+mongoShape(f.Value, f.Key == "pipeline" || f.Key == "$and" || f.Key == "$or"))
		}
		return "{ " + strings.Join(parts, ", ") + " }"
	case bson.A:
		if len(v) == 0 {
			return "[]"
		}
		most, end := 1, ", …"
		if all {
			most = 20
		}
		if len(v) <= most {
			most, end = len(v), ""
		}
		parts := []string{}
		for _, item := range v[:most] {
			parts = append(parts, mongoShape(item, false))
		}
		return "[" + strings.Join(parts, ", ") + end + "]"
	default:
		return "?"
	}
}

var braces = regexp.MustCompile(`\{[^{}]*\}`)

// mongoEntry is a line of the log, which is JSON since version 4.4.
type mongoEntry struct {
	Time     bson.DateTime `bson:"t"`
	Severity string        `bson:"s"`
	Message  string        `bson:"msg"`
	Attr     bson.D        `bson:"attr"`
}

func parseMongoEntry(line string) (mongoEntry, bool) {
	var m mongoEntry
	if !strings.HasPrefix(line, "{") || bson.UnmarshalExtJSON([]byte(line), false, &m) != nil || m.Message == "" {
		return m, false
	}
	return m, true
}

func (m mongoEntry) attr(name string) any {
	for _, f := range m.Attr {
		if f.Key == name {
			return f.Value
		}
	}
	return nil
}

func (m mongoEntry) number(name string) any {
	switch v := m.attr(name).(type) {
	case int32:
		return float64(v)
	case int64:
		return float64(v)
	case float64:
		return v
	}
	return nil
}

func (m mongoEntry) text(name string) string {
	s, _ := m.attr(name).(string)
	return s
}

func (m mongoEntry) slow() bool { return m.Message == "Slow query" }

func (m mongoEntry) command() string {
	c, _ := m.attr("command").(bson.D)
	return mongoCommand(c)
}

func (m mongoEntry) line() LogLine {
	l := LogLine{Time: m.Time.Time().UTC().Format("2006-01-02T15:04:05.000Z"), Severity: SeverityInfo}
	switch m.Severity {
	case "F", "E":
		l.Severity = SeverityError
	case "W":
		l.Severity = SeverityWarning
	}
	if m.slow() {
		l.Severity = SeverityWarning
		l.Text = clip(strings.TrimSpace(fmt.Sprintf("Slow query, %v ms  %s  %s  %s", m.number("durationMillis"), m.text("ns"), m.command(), m.text("planSummary"))))
		return l
	}
	parts := []string{m.Message}
	for _, f := range m.Attr {
		switch v := f.Value.(type) {
		case string:
			// An error can quote the document it is about.
			for braces.MatchString(v) {
				v = braces.ReplaceAllString(v, "?")
			}
			parts = append(parts, f.Key+"="+dblQuote.ReplaceAllString(v, "?"))
		case int32, int64, float64, bool:
			parts = append(parts, fmt.Sprintf("%s=%v", f.Key, v))
		}
	}
	l.Text = clip(maskSecrets(strings.Join(parts, " ")))
	return l
}

// parseMongoLine reads a line of any version. In the older ones the values can
// be anywhere.
func parseMongoLine(line string) LogLine {
	if m, ok := parseMongoEntry(line); ok {
		return m.line()
	}
	l := LogLine{Severity: severityOf(line)}
	if at := leadingTime.FindStringSubmatchIndex(line); at != nil {
		l.Time, line = line[at[2]:at[3]], line[at[1]:]
	}
	l.Text = redact(maskSecrets(line), true)
	return l
}

// recent reads the latest lines of the log the server keeps in memory.
func (e *mongoEngine) recent(ctx context.Context) ([]string, error) {
	raw, err := e.run(ctx, "admin", bson.E{Key: "getLog", Value: "global"})
	if err != nil {
		if mongoCode(err) == 13 {
			return nil, errors.New(mongoDenied)
		}
		return nil, err
	}
	var out struct {
		Log []string `bson:"log"`
	}
	err = bson.Unmarshal(raw, &out)
	return out.Log, err
}

func (e *mongoEngine) section(ctx context.Context, name string) ([]Table, error) {
	h, err := e.hello(ctx)
	if err != nil {
		return nil, err
	}
	why := func(err error) string {
		if mongoCode(err) == 13 {
			return mongoDenied
		}
		return clip(err.Error())
	}
	switch name {
	case "queries":
		return e.queries(ctx, h, why), nil
	case "connections":
		t := newTable("Connections", "Client", "User", "Application", "State", "Namespace", "Operation", "Running for:ms")
		ops, err := e.operations(ctx, true)
		if err != nil {
			t.Note = why(err)
		}
		for _, op := range ops {
			if op.Client == "" {
				continue
			}
			state, took := "idle", any(nil)
			if op.Active {
				state, took = "active", op.Micros/1000
			}
			t.add(op.Client, op.user(), op.App, state, op.NS, op.Kind, took)
		}
		return []Table{t}, nil
	case "replication":
		return e.replicationTables(ctx, h, why), nil
	case "storage":
		return e.storage(ctx, h, why), nil
	case "configuration":
		t := newTable("Settings", "Setting", "Value")
		raw, err := e.run(ctx, "admin", bson.E{Key: "getCmdLineOpts", Value: 1})
		if err != nil {
			t.Note = why(err)
			return []Table{t}, nil
		}
		for _, k := range []string{"net.port", "net.bindIp", "net.bindIpAll", "net.maxIncomingConnections", "net.tls.mode", "security.authorization", "security.clusterAuthMode", "replication.replSetName", "replication.oplogSizeMB",
			"sharding.clusterRole", "sharding.configDB", "storage.dbPath", "storage.engine", "storage.directoryPerDB", "storage.wiredTiger.engineConfig.cacheSizeGB", "operationProfiling.mode", "operationProfiling.slowOpThresholdMs", "systemLog.destination", "systemLog.path"} {
			v, err := raw.LookupErr(append([]string{"parsed"}, strings.Split(k, ".")...)...)
			if err != nil {
				continue
			}
			if s, ok := v.StringValueOK(); ok {
				t.add(k, s)
			} else if b, ok := v.BooleanOK(); ok {
				t.add(k, strconv.FormatBool(b))
			} else if n, ok := v.AsFloat64OK(); ok {
				t.add(k, strconv.FormatFloat(n, 'f', -1, 64))
			}
		}
		if len(t.Rows) == 0 {
			t.Note = "The server runs with its default settings."
		}
		return []Table{t}, nil
	case "backups":
		return []Table{}, nil
	default:
		return nil, errors.New("unknown section")
	}
}

func (o mongoOp) user() string {
	if len(o.Users) == 0 {
		return ""
	}
	return o.Users[0].User
}

func (e *mongoEngine) queries(ctx context.Context, h mongoHello, why func(error) string) []Table {
	running := newTable("Running operations", "Namespace", "Operation", "Command:code", "Running for:ms", "Plan", "Waits for a lock", "User", "Client")
	if ops, err := e.operations(ctx, false); err != nil {
		running.Note = why(err)
	} else {
		slices.SortFunc(ops, func(a, b mongoOp) int { return cmp.Compare(b.Micros, a.Micros) })
		for _, op := range ops {
			if !op.Active || op.standing() {
				continue
			}
			waits := "no"
			if op.Waiting {
				waits = "yes"
			}
			running.add(op.NS, op.Kind, mongoCommand(op.Command), op.Micros/1000, op.Plan, waits, op.user(), op.Client)
		}
	}
	slow := newTable("Slow operations", "At:time", "Took:ms", "Namespace", "Command:code", "Plan", "Documents examined:number", "Returned:number")
	if lines, err := e.recent(ctx); err != nil {
		slow.Note = why(err)
	} else {
		for i := len(lines) - 1; i >= 0 && len(slow.Rows) < 100; i-- {
			if m, ok := parseMongoEntry(lines[i]); ok && m.slow() && m.text("appName") != appName {
				slow.add(m.line().Time, m.number("durationMillis"), m.text("ns"), m.command(), m.text("planSummary"), m.number("docsExamined"), m.number("nreturned"))
			}
		}
		if len(slow.Rows) == 0 {
			slow.Note = "None among the last lines of the server's log."
		}
	}
	if h.router() {
		return []Table{running, slow}
	}
	top := newTable("Collections by total time", "Collection", "Total time:ms", "Reads:number", "Read time:ms", "Writes:number", "Write time:ms")
	if raw, err := e.run(ctx, "admin", bson.E{Key: "top", Value: 1}); err != nil {
		top.Note = why(err)
	} else {
		for _, c := range mongoTop(raw) {
			if len(top.Rows) < 200 {
				top.add(c.ns, c.total/1000, c.reads, c.readTime/1000, c.writes, c.writeTime/1000)
			}
		}
	}
	return []Table{top, slow, running}
}

type mongoUse struct {
	ns                                        string
	total, reads, readTime, writes, writeTime float64
}

func mongoTop(raw bson.Raw) []mongoUse {
	out := []mongoUse{}
	totals, ok := raw.Lookup("totals").DocumentOK()
	if !ok {
		return out
	}
	all, err := totals.Elements()
	if err != nil {
		return out
	}
	for _, el := range all {
		doc, ok := el.Value().DocumentOK()
		if db, name, _ := strings.Cut(el.Key(), "."); !ok || name == "" || name == "$cmd" || db == "admin" || db == "local" || db == "config" || strings.HasPrefix(name, "system.") {
			continue
		}
		out = append(out, mongoUse{el.Key(), mongoValue(doc, "total", "time"), mongoValue(doc, "readLock", "count"), mongoValue(doc, "readLock", "time"), mongoValue(doc, "writeLock", "count"), mongoValue(doc, "writeLock", "time")})
	}
	slices.SortFunc(out, func(a, b mongoUse) int { return cmp.Or(cmp.Compare(b.total, a.total), cmp.Compare(a.ns, b.ns)) })
	return out
}

func (e *mongoEngine) replicationTables(ctx context.Context, h mongoHello, why func(error) string) []Table {
	if h.router() {
		t := newTable("Servers behind this router", "Server", "Role", "State", "Part of")
		st := blankStatus("")
		e.shards(ctx, &reading{Status: &st, counters: map[string]float64{}}, e.serverStatus(ctx))
		t.Note = st.Replication.Problem
		for _, p := range st.Replication.Peers {
			t.add(p.Addr, p.Role, p.State, p.Detail)
		}
		return []Table{t}
	}
	if h.SetName == "" {
		return []Table{unavailable("Replication", "This server is not part of a replica set.")}
	}
	t := newTable("Members of "+h.SetName, "Member", "Role", "State", "Reachable", "Last applied:time", "Behind:seconds", "Copies from", "Message")
	members, err := e.members(ctx)
	if err != nil {
		t.Note = why(err)
		return []Table{t}
	}
	var newest time.Time
	for _, m := range members {
		if m.role() == "primary" {
			newest = m.Applied
		}
	}
	for _, m := range members {
		applied, behind, reach := any(nil), any(nil), "yes"
		if m.Applied.Unix() > 0 {
			applied = stamp(m.Applied)
			if m.role() == "replica" && !newest.IsZero() {
				behind = max(0, newest.Sub(m.Applied).Seconds())
			}
		}
		if m.Health != 1 {
			reach = "no"
		}
		t.add(m.Name, m.role(), strings.ToLower(m.State), reach, applied, behind, m.Source, m.Message)
	}
	return []Table{t}
}

func (e *mongoEngine) serverStatus(ctx context.Context) bson.Raw {
	raw, _ := e.run(ctx, "admin", bson.E{Key: "serverStatus", Value: 1})
	return raw
}

func (e *mongoEngine) storage(ctx context.Context, h mongoHello, why func(error) string) []Table {
	dbs := newTable("Databases", "Database", "On disk:bytes", "Data:bytes", "Indexes:bytes", "Collections:number", "Documents:number")
	raw, err := e.run(ctx, "admin", bson.E{Key: "listDatabases", Value: 1})
	if err != nil {
		dbs.Note = why(err)
	} else {
		var out struct {
			Databases []struct {
				Name string  `bson:"name"`
				Size float64 `bson:"sizeOnDisk"`
			} `bson:"databases"`
		}
		if err := bson.Unmarshal(raw, &out); err != nil {
			dbs.Note = why(err)
		} else if len(out.Databases) == 0 {
			dbs.Note = mongoDenied
		}
		slices.SortFunc(out.Databases, func(a, b struct {
			Name string  `bson:"name"`
			Size float64 `bson:"sizeOnDisk"`
		}) int {
			return cmp.Compare(b.Size, a.Size)
		})
		for i, db := range out.Databases {
			row := []any{db.Name, db.Size, nil, nil, nil, nil}
			if i < 50 {
				if s, err := e.run(ctx, db.Name, bson.E{Key: "dbStats", Value: 1}); err == nil {
					row = []any{db.Name, db.Size, mongoValue(s, "dataSize"), mongoValue(s, "indexSize"), mongoValue(s, "collections"), mongoValue(s, "objects")}
				}
			}
			dbs.add(row...)
		}
	}
	if h.router() {
		return []Table{dbs}
	}
	largest := newTable("Largest collections", "Collection", "Data:bytes", "On disk:bytes", "Indexes:bytes", "Documents:number", "Average document:bytes")
	raw, err = e.run(ctx, "admin", bson.E{Key: "top", Value: 1})
	if err != nil {
		largest.Note = why(err)
		return []Table{dbs, largest}
	}
	used := mongoTop(raw)
	if len(used) > 200 {
		used = used[:200]
		largest.Note = "Only the 200 most used collections were measured."
	}
	for _, c := range used {
		db, name, _ := strings.Cut(c.ns, ".")
		// A dropped collection can still be listed.
		if s, err := e.collStats(ctx, db, name); err == nil {
			largest.add(c.ns, mongoValue(s, "storageStats", "size"), mongoValue(s, "storageStats", "storageSize"), mongoValue(s, "storageStats", "totalIndexSize"), mongoValue(s, "storageStats", "count"), mongoValue(s, "storageStats", "avgObjSize"))
		}
	}
	slices.SortFunc(largest.Rows, func(a, b []any) int { return cmp.Compare(b[2].(float64), a[2].(float64)) })
	return []Table{dbs, largest}
}

func (e *mongoEngine) logs(ctx context.Context, kind string, lines int) (Log, error) {
	recent, err := e.recent(ctx)
	if err != nil {
		return Log{}, err
	}
	out := Log{Source: "getLog", Lines: []LogLine{}}
	for _, line := range recent {
		if kind != LogServer {
			if m, ok := parseMongoEntry(line); !ok || !m.slow() {
				continue
			}
		}
		out.Lines = append(out.Lines, parseMongoLine(line))
	}
	if len(out.Lines) > lines {
		out.Lines = out.Lines[len(out.Lines)-lines:]
	}
	if len(out.Lines) == 0 && kind != LogServer {
		out.Note = "No slow query among the last lines of the server's log."
	}
	return out, nil
}

func (e *mongoEngine) permissions(ctx context.Context) []Check {
	out := []Check{}
	try := func(name, denied string, err error) {
		c := Check{Name: name, State: CheckOK, Text: "Can be read."}
		if err != nil {
			c.State, c.Text = CheckWarning, denied
		}
		out = append(out, c)
	}
	_, err := e.run(ctx, "admin", bson.E{Key: "serverStatus", Value: 1})
	try("Server status", mongoDenied, err)
	_, err = e.operations(ctx, false)
	try("Running operations", mongoDenied, err)
	_, err = e.recent(ctx)
	try("Server log", mongoDenied, err)
	if h, err := e.hello(ctx); err == nil && h.SetName != "" {
		_, err = e.members(ctx)
		try("Replication", mongoDenied, err)
	}
	return out
}
