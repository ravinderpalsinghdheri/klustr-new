package databases

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

type redisEngine struct {
	in     Instance
	client *redis.Client
}

func newRedis(in Instance, secret string, dial dialFunc) engine {
	db, _ := strconv.Atoi(in.Database)
	return &redisEngine{in: in, client: redis.NewClient(&redis.Options{
		Addr: in.address(), Username: in.User, Password: secret, DB: db, Dialer: dial, TLSConfig: in.tlsConfig(), ClientName: appName,
		PoolSize: 2, MaxRetries: -1, DialerRetries: 1, DialTimeout: dialTimeout, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second,
		ContextTimeoutEnabled: true, DisableIdentity: true, Protocol: 2,
	})}
}

func (e *redisEngine) close() { _ = e.client.Close() }

func redisProblem(err error) error {
	if err == nil {
		return nil
	}
	for _, code := range []string{"NOAUTH", "WRONGPASS", "ERR invalid password", "ERR AUTH", "ERR Client sent AUTH"} {
		if strings.HasPrefix(err.Error(), code) {
			return authError{err}
		}
	}
	return err
}

func (e *redisEngine) info(ctx context.Context) (map[string]string, error) {
	// ALL leaves out the modules, and older servers know it too.
	text, err := e.client.Info(ctx, "all").Result()
	if err != nil {
		return nil, redisProblem(err)
	}
	return parseInfo(text), nil
}

func parseInfo(text string) map[string]string {
	out := map[string]string{}
	for line := range strings.Lines(text) {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), ":"); ok && !strings.HasPrefix(k, "#") {
			out[k] = v
		}
	}
	return out
}

// fields reads "a=1,b=2".
func fields(s string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(s, ",") {
		if k, v, ok := strings.Cut(part, "="); ok {
			out[k] = v
		}
	}
	return out
}

func (e *redisEngine) config(ctx context.Context, name string) (string, bool) {
	v, err := e.client.ConfigGet(ctx, name).Result()
	return v[name], err == nil && v[name] != ""
}

func (e *redisEngine) collect(ctx context.Context, r *reading) error {
	info, err := e.info(ctx)
	if err != nil {
		return err
	}
	r.Version = info["redis_version"]
	if v := info["valkey_version"]; v != "" {
		r.Version = v + " Valkey"
	}
	r.gauge("uptime_s", atof(info["uptime_in_seconds"]))
	r.gauge("connections", atof(info["connected_clients"]))
	if v, ok := info["maxclients"]; ok {
		r.gauge("connections_max", atof(v))
	} else if v, ok := e.config(ctx, "maxclients"); ok {
		r.gauge("connections_max", atof(v))
	}
	if info["redis_mode"] == "sentinel" {
		return e.sentinel(ctx, r)
	}
	if v, ok := e.config(ctx, "dir"); ok {
		r.DataDir = v
	}
	r.gauge("blocked", atof(info["blocked_clients"]))
	r.gauge("engine_mem_bytes", atof(info["used_memory"]))
	if limit := atof(info["maxmemory"]); limit > 0 {
		r.gauge("memory_limit_pct", atof(info["used_memory"])/limit*100)
	} else {
		r.note("memory_limit_pct", "maxmemory is not set.")
	}
	r.gauge("fragmentation", atof(info["mem_fragmentation_ratio"]))
	r.counter("queries", atof(info["total_commands_processed"]))
	r.counter("new_connections", atof(info["total_connections_received"]))
	r.counter("cache_hits", atof(info["keyspace_hits"]))
	r.counter("cache_misses", atof(info["keyspace_misses"]))
	r.counter("db_rx", atof(info["total_net_input_bytes"]))
	r.counter("db_tx", atof(info["total_net_output_bytes"]))
	r.counter("errors", atof(info["total_error_replies"]))
	r.gauge("evicted_keys", atof(info["evicted_keys"]))
	usec, calls, keys, databases := 0.0, 0.0, 0.0, 0.0
	for k, v := range info {
		if strings.HasPrefix(k, "cmdstat_") {
			f := fields(v)
			usec += atof(f["usec"])
			calls += atof(f["calls"])
		}
		if n, ok := strings.CutPrefix(k, "db"); ok && strings.HasPrefix(v, "keys=") {
			if _, err := strconv.Atoi(n); err == nil {
				keys += atof(fields(v)["keys"])
				databases++
			}
		}
	}
	r.counter("query_ms", usec/1000)
	r.counter("timed_queries", calls)
	r.gauge("keys", keys)
	r.gauge("databases", databases)
	// The entries are numbered, so the last number counts them all.
	if slow, err := e.client.SlowLogGet(ctx, 1).Result(); err == nil {
		n := 0.0
		if len(slow) > 0 {
			n = float64(slow[0].ID) + 1
		}
		r.counter("slow", n)
	} else {
		r.note("slow_queries", "The account may not read SLOWLOG.")
	}
	if _, ok := info["aof_base_size"]; ok {
		r.gauge("wal_bytes", atof(info["aof_current_size"]))
	}
	r.gauge("size_bytes", atof(info["used_memory_dataset"]))
	r.note("deadlocks", "Redis has no locks.")
	r.note("tps", "Redis does not count transactions.")
	if last := atof(info["rdb_last_save_time"]); last > 0 {
		r.gauge("rdb_age_s", time.Since(time.Unix(int64(last), 0)).Seconds())
	}
	if err := e.replication(ctx, r, info); err != nil {
		return err
	}
	return nil
}

func (e *redisEngine) replication(ctx context.Context, r *reading, info map[string]string) error {
	rep := &r.Replication
	rep.Role = "standalone"
	rep.Self = append(rep.Self, "port:"+info["tcp_port"])
	// Where the others see it, which a tunnel or a container hides.
	if own, err := e.client.Do(ctx, "CLIENT", "INFO").Text(); err == nil {
		for _, part := range strings.Fields(own) {
			if addr, ok := strings.CutPrefix(part, "laddr="); ok {
				rep.Self = append(rep.Self, addr)
			}
		}
	}
	if id := info["master_replid"]; id != "" {
		rep.Key = "redis-" + id
	}
	if info["role"] == "slave" {
		rep.Kind, rep.Role, rep.Mode = "Redis replication", "replica", "asynchronous"
		rep.Upstream = net.JoinHostPort(info["master_host"], info["master_port"])
		broken := 0.0
		if info["master_link_status"] != "up" {
			broken, rep.Problem = 1, "The link to the primary is "+info["master_link_status"]+"."
		} else {
			r.gauge("replication_lag_s", atof(info["master_last_io_seconds_ago"]))
		}
		r.gauge("replication_broken", broken)
	}
	offset := atof(info["master_repl_offset"])
	for i := 0; ; i++ {
		v, ok := info["slave"+strconv.Itoa(i)]
		if !ok {
			break
		}
		f := fields(v)
		addr := net.JoinHostPort(f["ip"], f["port"])
		behind := max(0, offset-atof(f["offset"]))
		peer := Peer{Name: addr, Addr: addr, Role: "replica", State: f["state"], Healthy: f["state"] == "online", LagBytes: &behind}
		if lag, err := strconv.ParseFloat(f["lag"], 64); err == nil && lag >= 0 {
			peer.LagSeconds = &lag
		}
		rep.Peers = append(rep.Peers, peer)
	}
	if len(rep.Peers) > 0 && rep.Role == "standalone" {
		rep.Kind, rep.Role, rep.Mode = "Redis replication", "primary", "asynchronous"
		lag, broken := 0.0, 0.0
		for _, p := range rep.Peers {
			if p.LagSeconds != nil {
				lag = max(lag, *p.LagSeconds)
			}
			if !p.Healthy {
				broken = 1
			}
		}
		r.gauge("replication_lag_s", lag)
		r.gauge("replication_broken", broken)
	}
	if info["cluster_enabled"] != "1" {
		return nil
	}
	nodes, err := e.client.ClusterNodes(ctx).Result()
	if err != nil {
		r.note("nodes_down", err.Error())
		return nil
	}
	upstream := rep.Peers
	rep.Kind, rep.Peers = "Redis Cluster", []Peer{}
	names := map[string]string{}
	parsed := parseClusterNodes(nodes)
	for _, n := range parsed {
		names[n.id] = n.peer.Addr
	}
	ids, down := []string{}, 0.0
	for _, n := range parsed {
		ids = append(ids, n.id)
		if n.self {
			rep.Role = n.peer.Role
			rep.Self = append(rep.Self, n.peer.Addr)
			continue
		}
		if !n.peer.Healthy {
			down++
		}
		if n.master != "" {
			n.peer.Detail = "replica of " + names[n.master]
		}
		for _, u := range upstream {
			if u.Addr == n.peer.Addr {
				n.peer.LagSeconds, n.peer.LagBytes = u.LagSeconds, u.LagBytes
			}
		}
		rep.Peers = append(rep.Peers, n.peer)
	}
	sort.Strings(ids)
	if len(ids) > 0 {
		rep.Key = "redis-cluster-" + ids[0]
	}
	r.gauge("nodes_down", down)
	state := parseInfo(e.client.ClusterInfo(ctx).Val())
	r.gauge("cluster_slots", atof(state["cluster_slots_ok"]))
	broken := 0.0
	if state["cluster_state"] != "ok" {
		broken, rep.Problem = 1, "The cluster state is "+state["cluster_state"]+"."
	}
	r.gauge("replication_broken", max(broken, r.Metrics["replication_broken"]))
	return nil
}

type clusterNode struct {
	id, master string
	self       bool
	peer       Peer
}

func parseClusterNodes(text string) []clusterNode {
	out := []clusterNode{}
	for line := range strings.Lines(text) {
		f := strings.Fields(line)
		if len(f) < 8 {
			continue
		}
		addr, _, _ := strings.Cut(f[1], "@")
		n := clusterNode{id: f[0], peer: Peer{Name: addr, Addr: addr, Role: "replica", State: f[7], Healthy: f[7] == "connected"}}
		if f[3] != "-" {
			n.master = f[3]
		}
		for _, flag := range strings.Split(f[2], ",") {
			switch flag {
			case "myself":
				n.self = true
			case "master":
				n.peer.Role = "primary"
				n.peer.Detail = strings.Join(f[8:], " ")
			case "fail", "fail?", "noaddr", "handshake":
				n.peer.State, n.peer.Healthy = flag, false
			}
		}
		if n.peer.Role == "primary" && n.peer.Detail != "" {
			n.peer.Detail = "slots " + n.peer.Detail
		}
		out = append(out, n)
	}
	return out
}

// flat reads the name and value list a sentinel answers with.
func flat(v any) map[string]string {
	out := map[string]string{}
	if list, ok := v.([]any); ok {
		for i := 0; i+1 < len(list); i += 2 {
			out[fmt.Sprint(list[i])] = fmt.Sprint(list[i+1])
		}
	}
	return out
}

func (e *redisEngine) sentinel(ctx context.Context, r *reading) error {
	rep := &r.Replication
	rep.Kind, rep.Role, rep.Mode = "Redis Sentinel", "sentinel", "automatic failover"
	masters, err := e.client.Do(ctx, "SENTINEL", "MASTERS").Slice()
	if err != nil {
		return redisProblem(err)
	}
	down := 0.0
	add := func(f map[string]string, role, detail string) {
		flags := f["flags"]
		healthy := !strings.Contains(flags, "down") && !strings.Contains(flags, "disconnected")
		if !healthy {
			down++
		}
		addr := net.JoinHostPort(f["ip"], f["port"])
		rep.Peers = append(rep.Peers, Peer{Name: addr, Addr: addr, Role: role, State: flags, Healthy: healthy, Detail: detail})
	}
	for _, v := range masters {
		f := flat(v)
		name := f["name"]
		rep.Key = "sentinel-" + name
		add(f, "primary", name+", quorum "+f["quorum"])
		for _, sub := range []struct{ command, role string }{{"REPLICAS", "replica"}, {"SENTINELS", "sentinel"}} {
			list, err := e.client.Do(ctx, "SENTINEL", sub.command, name).Slice()
			if err != nil {
				continue
			}
			for _, item := range list {
				add(flat(item), sub.role, name)
			}
		}
	}
	r.gauge("nodes_down", down)
	return nil
}

// redisCommand keeps the command and its key. The rest are values.
func redisCommand(args []string) string {
	if len(args) <= 2 && (len(args) == 0 || !strings.EqualFold(args[0], "AUTH")) {
		return clip(strings.Join(args, " "))
	}
	if strings.EqualFold(args[0], "AUTH") || strings.EqualFold(args[0], "HELLO") || strings.EqualFold(args[0], "ACL") || strings.EqualFold(args[0], "CONFIG") {
		return args[0] + " ?"
	}
	return clip(args[0] + " " + args[1] + strings.Repeat(" ?", min(len(args)-2, 8)))
}

func (e *redisEngine) slowlog(ctx context.Context, n int64) ([]redis.SlowLog, error) {
	entries, err := e.client.SlowLogGet(ctx, n).Result()
	return entries, redisProblem(err)
}

func (e *redisEngine) section(ctx context.Context, name string) ([]Table, error) {
	info, err := e.info(ctx)
	if err != nil {
		return nil, err
	}
	clients := func(title string, wanted func(map[string]string) bool) Table {
		t := newTable(title, "ID:number", "Client", "Name", "User", "Database:number", "Connected for:seconds", "Idle for:seconds", "Last command", "Memory:bytes")
		list, err := e.client.ClientList(ctx).Result()
		if err != nil {
			t.Note = err.Error()
			return t
		}
		for line := range strings.Lines(list) {
			f := map[string]string{}
			for _, part := range strings.Fields(line) {
				if k, v, ok := strings.Cut(part, "="); ok {
					f[k] = v
				}
			}
			if f["name"] != appName && wanted(f) {
				t.add(atof(f["id"]), f["addr"], f["name"], f["user"], atof(f["db"]), atof(f["age"]), atof(f["idle"]), f["cmd"], atof(f["tot-mem"]))
			}
		}
		return t
	}
	if info["redis_mode"] == "sentinel" && name != "connections" {
		if name != "replication" {
			return []Table{}, nil
		}
		st := blankStatus("")
		if err := e.sentinel(ctx, &reading{Status: &st, counters: map[string]float64{}}); err != nil {
			return nil, err
		}
		t := newTable("Watched by this sentinel", "Address", "Role", "State", "Group")
		for _, p := range st.Replication.Peers {
			t.add(p.Addr, p.Role, p.State, p.Detail)
		}
		return []Table{t}, nil
	}
	switch name {
	case "queries":
		commands := newTable("Commands by total time", "Command", "Calls:number", "Total time:ms", "Average:ms", "Failed:number", "Rejected:number")
		for k, v := range info {
			if c, ok := strings.CutPrefix(k, "cmdstat_"); ok {
				f := fields(v)
				commands.add(strings.ReplaceAll(c, "|", " "), atof(f["calls"]), atof(f["usec"])/1000, atof(f["usec_per_call"])/1000, atof(f["failed_calls"]), atof(f["rejected_calls"]))
			}
		}
		sort.Slice(commands.Rows, func(i, j int) bool { return commands.Rows[i][2].(float64) > commands.Rows[j][2].(float64) })
		slow := newTable("Slow log", "Command:text", "Took:ms", "At:time", "Client")
		if entries, err := e.slowlog(ctx, 100); err != nil {
			slow.Note = err.Error()
		} else {
			for _, s := range entries {
				slow.add(redisCommand(s.Args), float64(s.Duration.Microseconds())/1000, stamp(s.Time), s.ClientAddr)
			}
		}
		return []Table{commands, slow, clients("Blocked clients", func(f map[string]string) bool { return strings.Contains(f["flags"], "b") })}, nil
	case "connections":
		return []Table{clients("Clients", func(map[string]string) bool { return true })}, nil
	case "replication":
		t := newTable("Replication", "Property", "Value")
		for _, k := range []string{"role", "master_host", "master_port", "master_link_status", "master_last_io_seconds_ago", "master_sync_in_progress", "connected_slaves", "min_slaves_good_slaves", "master_replid", "master_repl_offset", "slave_repl_offset", "repl_backlog_active", "repl_backlog_size", "cluster_enabled"} {
			if v, ok := info[k]; ok {
				t.add(strings.ReplaceAll(k, "_", " "), v)
			}
		}
		out := []Table{t}
		if info["cluster_enabled"] == "1" {
			nodes := newTable("Cluster nodes", "Node", "Role", "State", "Slots or primary")
			if text, err := e.client.ClusterNodes(ctx).Result(); err == nil {
				all := parseClusterNodes(text)
				names := map[string]string{}
				for _, n := range all {
					names[n.id] = n.peer.Addr
				}
				for _, n := range all {
					if n.master != "" {
						n.peer.Detail = "replica of " + names[n.master]
					}
					nodes.add(n.peer.Addr, n.peer.Role, n.peer.State, n.peer.Detail)
				}
			} else {
				nodes.Note = err.Error()
			}
			out = append(out, nodes)
		}
		return out, nil
	case "storage":
		keys := newTable("Keyspace", "Database", "Keys:number", "With expiry:number", "Average TTL:seconds")
		for i := range 64 {
			if v, ok := info["db"+strconv.Itoa(i)]; ok {
				f := fields(v)
				keys.add("db"+strconv.Itoa(i), atof(f["keys"]), atof(f["expires"]), atof(f["avg_ttl"])/1000)
			}
		}
		memory := newTable("Memory", "Part", "Size:bytes")
		for _, m := range [][2]string{{"Used", "used_memory"}, {"Resident", "used_memory_rss"}, {"Peak", "used_memory_peak"}, {"Dataset", "used_memory_dataset"}, {"Overhead", "used_memory_overhead"}, {"Limit", "maxmemory"}, {"Append-only file", "aof_current_size"}} {
			if v, ok := info[m[1]]; ok {
				memory.add(m[0], atof(v))
			}
		}
		return []Table{keys, memory}, nil
	case "configuration":
		t := newTable("Settings", "Setting", "Value")
		for _, k := range []string{"maxmemory", "maxmemory-policy", "maxclients", "save", "appendonly", "appendfsync", "timeout", "tcp-keepalive", "slowlog-log-slower-than", "dir", "logfile", "protected-mode", "bind"} {
			if v, err := e.client.ConfigGet(ctx, k).Result(); err == nil {
				t.add(k, v[k])
			} else if len(t.Rows) == 0 {
				t.Note = err.Error()
				break
			}
		}
		return []Table{t}, nil
	case "backups":
		t := newTable("Snapshots on this server", "Property", "Value")
		if v := atof(info["rdb_last_save_time"]); v > 0 {
			t.add("Last RDB snapshot", stamp(time.Unix(int64(v), 0)))
		}
		for _, m := range [][2]string{{"Last result", "rdb_last_bgsave_status"}, {"Last duration in seconds", "rdb_last_bgsave_time_sec"}, {"Changes since then", "rdb_changes_since_last_save"}, {"Append-only file", "aof_enabled"}, {"Last append-only rewrite", "aof_last_bgrewrite_status"}} {
			if v, ok := info[m[1]]; ok {
				t.add(m[0], v)
			}
		}
		return []Table{t}, nil
	default:
		return nil, errors.New("unknown section")
	}
}

func (e *redisEngine) logs(ctx context.Context, kind string, lines int) (Log, error) {
	if kind != LogServer {
		if info, err := e.info(ctx); err == nil && info["redis_mode"] == "sentinel" {
			return Log{Lines: []LogLine{}, Note: "A sentinel has no slow log."}, nil
		}
		entries, err := e.slowlog(ctx, int64(lines))
		if err != nil {
			return Log{}, err
		}
		out := Log{Source: "SLOWLOG", Lines: []LogLine{}}
		for i := len(entries) - 1; i >= 0; i-- {
			s := entries[i]
			out.Lines = append(out.Lines, LogLine{Time: s.Time.UTC().Format(time.RFC3339), Severity: SeverityWarning, Text: fmt.Sprintf("%.3f ms  %s  %s", float64(s.Duration.Microseconds())/1000, s.ClientAddr, redisCommand(s.Args))})
		}
		return out, nil
	}
	path, ok := e.config(ctx, "logfile")
	if !ok {
		return Log{}, errLogElsewhere
	}
	dir, _ := e.config(ctx, "dir")
	return Log{Source: absolute(dir, path)}, errLogElsewhere
}

func (e *redisEngine) permissions(ctx context.Context) []Check {
	out := []Check{}
	try := func(name, denied string, err error) {
		c := Check{Name: name, State: CheckOK, Text: "Can be read."}
		if err != nil {
			c.State, c.Text = CheckWarning, denied
		}
		out = append(out, c)
	}
	try("Slow log", "The account may not read SLOWLOG.", e.client.SlowLogGet(ctx, 1).Err())
	try("Clients", "The account may not run CLIENT LIST.", e.client.ClientList(ctx).Err())
	try("Configuration", "The account may not run CONFIG GET, so limits and folders stay unknown.", e.client.ConfigGet(ctx, "maxmemory").Err())
	return out
}
