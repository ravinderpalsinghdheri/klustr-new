package databases

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
)

// clickhouse talks to the HTTP interface, port 8123 unless changed.
type clickhouse struct {
	in     Instance
	secret string
	client *http.Client

	mu sync.Mutex
	// plain is set for an account whose profile lets no setting be changed.
	plain bool
}

func newClickHouse(in Instance, secret string, dial dialFunc) engine {
	return &clickhouse{in: in, secret: secret, client: &http.Client{
		Transport: &http.Transport{DialContext: dial, TLSClientConfig: in.tlsConfig(), MaxConnsPerHost: 2, TLSHandshakeTimeout: dialTimeout, DisableCompression: true},
		// A password must not follow a redirect to somewhere else.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (e *clickhouse) close() { e.client.CloseIdleConnections() }

func (e *clickhouse) query(ctx context.Context, sql string) ([][]any, error) {
	rows, err := e.send(ctx, sql)
	// Code 164: the profile is read-only already and takes no settings.
	if err != nil && strings.Contains(err.Error(), "readonly") && !e.isPlain() {
		e.mu.Lock()
		e.plain = true
		e.mu.Unlock()
		return e.send(ctx, sql)
	}
	return rows, err
}

func (e *clickhouse) isPlain() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.plain
}

func (e *clickhouse) send(ctx context.Context, sql string) ([][]any, error) {
	scheme := "http"
	if e.in.TLS != TLSOff {
		scheme = "https"
	}
	params := url.Values{}
	if !e.isPlain() {
		params.Set("max_execution_time", "10")
		params.Set("readonly", "1")
		params.Set("log_queries", "0")
	}
	if e.in.Database != "" {
		params.Set("database", e.in.Database)
	}
	u := url.URL{Scheme: scheme, Host: e.in.address(), Path: "/", RawQuery: params.Encode()}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewBufferString(sql+" FORMAT JSONCompact"))
	if err != nil {
		return nil, err
	}
	user := e.in.User
	if user == "" {
		user = "default"
	}
	req.Header.Set("X-ClickHouse-User", user)
	if e.secret != "" {
		req.Header.Set("X-ClickHouse-Key", e.secret)
	}
	req.Header.Set("User-Agent", appName)
	res, err := e.client.Do(req)
	if err != nil {
		var u *url.Error
		if errors.As(err, &u) {
			err = u.Err
		}
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxAnswer))
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		text := strings.TrimSpace(string(body))
		if text == "" {
			text = "the server answered with status " + res.Status
		}
		// The first sentence says it all; the rest is the version and the SQL.
		text, _, _ = strings.Cut(text, " (version ")
		err := errors.New(clip(strings.TrimPrefix(text, "Code: ")))
		code := res.Header.Get("X-ClickHouse-Exception-Code")
		if code == "516" || code == "192" || code == "193" || code == "194" || res.StatusCode == http.StatusUnauthorized {
			return nil, authError{errors.New("the user name or password is wrong")}
		}
		return nil, err
	}
	var answer struct {
		Data [][]any `json:"data"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		return nil, errors.New("this is not the HTTP interface of ClickHouse; its port is usually 8123, or 8443 with TLS")
	}
	return answer.Data, nil
}

func num(v any) float64 {
	switch v := v.(type) {
	case float64:
		return v
	case string:
		return atof(v)
	default:
		return 0
	}
}

func (e *clickhouse) values(ctx context.Context, sql string) (map[string]float64, error) {
	rows, err := e.query(ctx, sql)
	if err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for _, r := range rows {
		if len(r) == 2 {
			out[fmt.Sprint(r[0])] = num(r[1])
		}
	}
	return out, nil
}

func (e *clickhouse) collect(ctx context.Context, r *reading) error {
	head, err := e.query(ctx, `SELECT version(), uptime(), hostName(), (SELECT any(substitution) FROM system.macros WHERE macro = 'cluster')`)
	if err != nil {
		return err
	}
	if len(head) == 0 || len(head[0]) < 4 {
		return errors.New("the server gave no version")
	}
	r.Version = fmt.Sprint(head[0][0])
	r.gauge("uptime_s", num(head[0][1]))
	r.Replication.Self = append(r.Replication.Self, fmt.Sprint(head[0][2]))
	gauges, err := e.values(ctx, `SELECT metric, value FROM system.metrics WHERE metric IN ('Query', 'TCPConnection', 'HTTPConnection', 'MySQLConnection', 'PostgreSQLConnection', 'Merge', 'PartMutation', 'ReadonlyReplica', 'MemoryTracking')`)
	if err != nil {
		return err
	}
	r.gauge("connections", gauges["TCPConnection"]+gauges["HTTPConnection"]+gauges["MySQLConnection"]+gauges["PostgreSQLConnection"])
	// The one asking does not count.
	r.gauge("connections_active", max(0, gauges["Query"]-1))
	r.gauge("merges", gauges["Merge"])
	r.gauge("mutations_running", gauges["PartMutation"])
	r.gauge("engine_mem_bytes", gauges["MemoryTracking"])
	if limits, err := e.values(ctx, `SELECT name, value FROM system.server_settings WHERE name IN ('max_connections', 'max_server_memory_usage')`); err == nil {
		r.gauge("connections_max", limits["max_connections"])
		if limit := limits["max_server_memory_usage"]; limit > 0 {
			r.gauge("memory_limit_pct", gauges["MemoryTracking"]/limit*100)
		}
	}
	counters, err := e.values(ctx, `SELECT event, value FROM system.events WHERE event IN ('Query', 'FailedQuery', 'QueryTimeMicroseconds', 'MarkCacheHits', 'MarkCacheMisses', 'SelectedRows', 'InsertedRows', 'NetworkReceiveBytes', 'NetworkSendBytes')`)
	if err != nil {
		return err
	}
	for counter, event := range map[string]string{
		"queries": "Query", "timed_queries": "Query", "errors": "FailedQuery", "cache_hits": "MarkCacheHits", "cache_misses": "MarkCacheMisses",
		"rows_read": "SelectedRows", "rows_written": "InsertedRows", "db_rx": "NetworkReceiveBytes", "db_tx": "NetworkSendBytes",
	} {
		r.counter(counter, counters[event])
	}
	r.counter("query_ms", counters["QueryTimeMicroseconds"]/1000)
	r.note("tps", "ClickHouse does not count transactions.")
	r.note("deadlocks", "ClickHouse has no row locks.")
	// The machine as ClickHouse sees it, unless another source is set.
	if e.in.HostSource == HostNone {
		if host, err := e.values(ctx, `SELECT metric, value FROM system.asynchronous_metrics WHERE metric IN ('OSIdleTimeNormalized', 'OSIOWaitTimeNormalized', 'OSMemoryTotal', 'OSMemoryAvailable')`); err == nil {
			if idle, ok := host["OSIdleTimeNormalized"]; ok {
				r.gauge("cpu_pct", max(0, min(100, 100*(1-idle-host["OSIOWaitTimeNormalized"]))))
			}
			if total := host["OSMemoryTotal"]; total > 0 {
				r.gauge("mem_total_bytes", total)
				r.gauge("mem_used_bytes", total-host["OSMemoryAvailable"])
				r.gauge("mem_pct", (total-host["OSMemoryAvailable"])/total*100)
			}
		}
	}
	if disks, err := e.query(ctx, `SELECT name, path, toString(type), total_space, unreserved_space FROM system.disks WHERE total_space > 0 AND total_space < 1e18`); err == nil {
		for _, d := range disks {
			total, free := num(d[3]), num(d[4])
			fs := Filesystem{Mount: fmt.Sprint(d[1]), Device: "disk " + fmt.Sprint(d[0]), Type: strings.ToLower(fmt.Sprint(d[2])), TotalBytes: total, FreeBytes: free, UsedBytes: total - free, UsedPercent: (total - free) / total * 100, Data: true}
			if d[0] == "default" {
				r.DataDir = fs.Mount
			}
			if e.in.HostSource == HostNone {
				r.Filesystems = append(r.Filesystems, fs)
				if fs.UsedPercent >= r.Metrics["disk_pct"] {
					r.gauge("disk_pct", fs.UsedPercent)
					r.gauge("disk_free_bytes", free)
				}
			}
		}
	}
	if rows, err := e.query(ctx, `SELECT count(), sum(bytes_on_disk), sum(rows), max(c) FROM (SELECT bytes_on_disk, rows, count() OVER (PARTITION BY database, table, partition_id) AS c FROM system.parts WHERE active)`); err == nil && len(rows) == 1 {
		r.gauge("parts", num(rows[0][0]))
		r.gauge("size_bytes", num(rows[0][1]))
		r.gauge("parts_per_partition", num(rows[0][3]))
	}
	if rows, err := e.query(ctx, `SELECT count() FROM system.databases WHERE name NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')`); err == nil && len(rows) == 1 {
		r.gauge("databases", num(rows[0][0]))
	}
	if rows, err := e.query(ctx, `SELECT countIf(NOT is_done), countIf(NOT is_done AND latest_fail_reason != '') FROM system.mutations`); err == nil && len(rows) == 1 {
		r.gauge("mutations_pending", num(rows[0][0]))
		r.gauge("mutations_failed", num(rows[0][1]))
	}
	if rows, err := e.query(ctx, `SELECT max(elapsed) FROM system.processes WHERE query_id != queryID()`); err == nil && len(rows) == 1 {
		r.gauge("longest_query_s", num(rows[0][0]))
	}
	// Not there until the first query was logged, or when logging is off.
	if rows, err := e.query(ctx, `SELECT count() FROM system.query_log WHERE event_date >= today() - 1 AND event_time > now() - 60 AND type != 'QueryStart' AND query_duration_ms > 1000`); err == nil && len(rows) == 1 {
		r.gauge("slow_queries", num(rows[0][0]))
	} else {
		r.note("slow_queries", "Needs system.query_log.")
	}
	return e.replication(ctx, r, fmt.Sprint(head[0][3]))
}

func (e *clickhouse) replication(ctx context.Context, r *reading, macro string) error {
	rep := &r.Replication
	rep.Role = "standalone"
	// The clusters every server has in its example configuration are left out.
	rows, err := e.query(ctx, `SELECT cluster, shard_num, replica_num, host_name, host_address, port, is_local, errors_count, estimated_recovery_time
FROM system.clusters WHERE cluster NOT LIKE 'test\\_%' AND cluster NOT LIKE '\\_%' AND cluster NOT IN ('default', 'all_groups.default', 'parallel_replicas') ORDER BY cluster, shard_num, replica_num`)
	if err != nil {
		rep.Problem = "Needs SELECT on system.clusters."
		return nil
	}
	name := macro
	if name == "" {
		for _, row := range rows {
			if num(row[6]) == 1 {
				name = fmt.Sprint(row[0])
				break
			}
		}
	}
	for _, row := range rows {
		if fmt.Sprint(row[0]) != name || name == "" {
			continue
		}
		where := fmt.Sprintf("shard %v, replica %v", row[1], row[2])
		addr := net.JoinHostPort(fmt.Sprint(row[3]), fmt.Sprint(row[5]))
		if num(row[6]) == 1 {
			rep.Self, rep.Mode = append(rep.Self, addr, fmt.Sprint(row[3])), where
			continue
		}
		failing := num(row[7])
		peer := Peer{Name: fmt.Sprint(row[3]), Addr: addr, Role: "node", State: "reachable", Healthy: failing == 0, Detail: where}
		if failing > 0 {
			peer.State = strconv.Itoa(int(failing)) + " recent errors"
		}
		rep.Peers = append(rep.Peers, peer)
	}
	if name != "" && (len(rep.Peers) > 0 || rep.Mode != "") {
		rep.Kind, rep.Role, rep.Key = "ClickHouse cluster", "node", "clickhouse-"+name
	}
	// lost is counted per table, so the worst table gives the number of nodes.
	tables, err := e.query(ctx, `SELECT count(), max(absolute_delay), max(total_replicas - active_replicas), sum(queue_size), countIf(is_readonly OR is_session_expired) FROM system.replicas`)
	if err != nil || len(tables) != 1 || num(tables[0][0]) == 0 {
		return nil
	}
	t := tables[0]
	r.gauge("replication_lag_s", num(t[1]))
	r.gauge("nodes_down", num(t[2]))
	r.gauge("replication_queue", num(t[3]))
	broken := 0.0
	if num(t[4]) > 0 {
		broken, rep.Problem = 1, fmt.Sprintf("%d replicated tables are read-only: the connection to Keeper is lost.", int(num(t[4])))
	}
	r.gauge("replication_broken", broken)
	return nil
}

func (e *clickhouse) table(ctx context.Context, t Table, sql string) Table {
	rows, err := e.query(ctx, sql)
	if err != nil {
		t.Note = err.Error()
		if strings.Contains(t.Note, "UNKNOWN_TABLE") {
			t.Note = "This server does not have it."
		}
		return t
	}
	for _, row := range rows {
		cells := make([]any, len(t.Columns))
		for i := range cells {
			if i >= len(row) || row[i] == nil {
				continue
			}
			switch t.Columns[i].Kind {
			case kindText:
				cells[i] = fmt.Sprint(row[i])
			case kindTime:
				if text := fmt.Sprint(row[i]); !strings.HasPrefix(text, "1970") {
					cells[i] = strings.Replace(text, " ", "T", 1) + "Z"
				}
			case kindCode:
				cells[i] = redact(fmt.Sprint(row[i]), false)
			default:
				cells[i] = num(row[i])
			}
		}
		t.Rows = append(t.Rows, cells)
	}
	return t
}

func (e *clickhouse) section(ctx context.Context, name string) ([]Table, error) {
	if _, err := e.query(ctx, `SELECT 1`); err != nil {
		return nil, err
	}
	switch name {
	case "queries":
		columns := []string{"Query:code", "User", "Calls:number", "Total time:ms", "Average:ms", "Slowest:ms", "Rows read:number", "Read:bytes", "Memory:bytes", "Errors:number", "Last seen:time"}
		top := `SELECT any(normalizeQuery(query)), any(user), count(), sum(query_duration_ms), avg(query_duration_ms), max(query_duration_ms), sum(read_rows), sum(read_bytes), max(memory_usage), countIf(exception_code != 0), toTimeZone(max(event_time), 'UTC')
FROM system.query_log WHERE event_date >= today() - 1 AND event_time > now() - 86400 AND type != 'QueryStart' AND is_initial_query GROUP BY normalized_query_hash ORDER BY `
		return []Table{
			e.table(ctx, newTable("Top queries of the last day by total time", columns...), top+`4 DESC LIMIT 25`),
			e.table(ctx, newTable("Slowest queries on average", columns...), top+`5 DESC LIMIT 25`),
			e.table(ctx, newTable("Running now", "ID", "Query:code", "User", "Running for:seconds", "Rows read:number", "Memory:bytes"),
				`SELECT query_id, query, user, elapsed, read_rows, memory_usage FROM system.processes WHERE query_id != queryID() ORDER BY elapsed DESC LIMIT 100`),
			e.table(ctx, newTable("Failed queries of the last day", "Error", "Count:number", "Last seen:time", "Query:code"),
				`SELECT errorCodeToName(exception_code), count(), toTimeZone(max(event_time), 'UTC'), any(normalizeQuery(query)) FROM system.query_log WHERE event_date >= today() - 1 AND event_time > now() - 86400 AND exception_code != 0 GROUP BY exception_code ORDER BY 2 DESC LIMIT 25`),
		}, nil
	case "connections":
		return []Table{
			e.table(ctx, newTable("Connections", "Protocol", "Open:number"), `SELECT replaceOne(metric, 'Connection', ''), value FROM system.metrics WHERE metric IN ('TCPConnection', 'HTTPConnection', 'MySQLConnection', 'PostgreSQLConnection', 'InterserverConnection') ORDER BY value DESC`),
			e.table(ctx, newTable("Clients with a running query", "User", "Client", "Name", "Running for:seconds", "Query:code"),
				`SELECT user, toString(address), client_name, elapsed, query FROM system.processes WHERE query_id != queryID() ORDER BY elapsed DESC LIMIT 200`),
		}, nil
	case "replication":
		return []Table{
			e.table(ctx, newTable("Shards and replicas", "Cluster", "Shard:number", "Replica:number", "Host", "Port:number", "Recent errors:number"),
				`SELECT cluster, shard_num, replica_num, host_name, port, errors_count FROM system.clusters WHERE cluster NOT LIKE 'test\\_%' ORDER BY cluster, shard_num, replica_num`),
			e.table(ctx, newTable("Replicated tables", "Table", "Leader", "Read-only", "Delay:seconds", "Queue:number", "Active replicas:number", "Replicas:number"),
				`SELECT concat(database, '.', table), if(is_leader, 'yes', 'no'), if(is_readonly, 'yes', 'no'), absolute_delay, queue_size, active_replicas, total_replicas FROM system.replicas ORDER BY absolute_delay DESC, queue_size DESC LIMIT 100`),
			e.table(ctx, newTable("Replication queue", "Table", "Type", "Created:time", "Tries:number", "Last problem"),
				`SELECT concat(database, '.', table), toString(type), toTimeZone(create_time, 'UTC'), num_tries, substring(last_exception, 1, 300) FROM system.replication_queue ORDER BY create_time LIMIT 100`),
			e.table(ctx, newTable("Keeper", "Name", "Host", "Port:number", "Connected:time", "Session"),
				`SELECT name, host, port, toTimeZone(connected_time, 'UTC'), if(is_expired, 'expired', 'open') FROM system.zookeeper_connection`),
		}, nil
	case "storage":
		return []Table{
			e.table(ctx, newTable("Largest tables", "Table", "On disk:bytes", "Uncompressed:bytes", "Rows:number", "Parts:number", "Last change:time"),
				`SELECT concat(database, '.', table), sum(bytes_on_disk), sum(data_uncompressed_bytes), sum(rows), count(), toTimeZone(max(modification_time), 'UTC') FROM system.parts WHERE active GROUP BY database, table ORDER BY 2 DESC LIMIT 50`),
			e.table(ctx, newTable("Merges running", "Table", "Progress:percent", "Running for:seconds", "Size:bytes"),
				`SELECT concat(database, '.', table), progress * 100, elapsed, total_size_bytes_compressed FROM system.merges ORDER BY elapsed DESC LIMIT 50`),
			e.table(ctx, newTable("Mutations not done", "Table", "Command:code", "Created:time", "Parts left:number", "Last problem"),
				`SELECT concat(database, '.', table), command, toTimeZone(create_time, 'UTC'), parts_to_do, substring(latest_fail_reason, 1, 300) FROM system.mutations WHERE NOT is_done ORDER BY create_time LIMIT 50`),
			e.table(ctx, newTable("Disks", "Name", "Path", "Size:bytes", "Free:bytes", "Type"), `SELECT name, path, total_space, free_space, toString(type) FROM system.disks`),
		}, nil
	case "configuration":
		return []Table{e.table(ctx, newTable("Server settings changed from their default", "Setting", "Value", "Default"),
			`SELECT name, value, default FROM system.server_settings WHERE changed AND name NOT ILIKE '%password%' AND name NOT ILIKE '%key%' ORDER BY name`)}, nil
	case "backups":
		return []Table{e.table(ctx, newTable("BACKUP commands since the server started", "Name", "Status", "Started:time", "Ended:time", "Size:bytes", "Problem"),
			`SELECT replaceRegexpAll(name, '\'[^\']*\'', '?'), toString(status), toTimeZone(start_time, 'UTC'), toTimeZone(end_time, 'UTC'), total_size, substring(error, 1, 200) FROM system.backups ORDER BY start_time DESC LIMIT 50`)}, nil
	default:
		return nil, errors.New("unknown section")
	}
}

func (e *clickhouse) logs(ctx context.Context, kind string, lines int) (Log, error) {
	sql, source := `SELECT toString(toTimeZone(event_time, 'UTC')), toString(level), concat(logger_name, ': ', message) FROM system.text_log WHERE event_date >= today() - 1 ORDER BY event_time DESC LIMIT `, "system.text_log"
	if kind != LogServer {
		sql, source = `SELECT toString(toTimeZone(event_time, 'UTC')), if(exception_code = 0, 'Warning', 'Error'), concat(toString(query_duration_ms), ' ms  ', user, '  ', normalizeQuery(query)) FROM system.query_log WHERE event_date >= today() - 1 AND type != 'QueryStart' AND (query_duration_ms > 1000 OR exception_code != 0) ORDER BY event_time DESC LIMIT `, "system.query_log"
	}
	rows, err := e.query(ctx, sql+strconv.Itoa(lines))
	if err != nil {
		if kind != LogServer {
			return Log{Source: source, Lines: []LogLine{}, Note: err.Error()}, nil
		}
		return Log{Source: "/var/log/clickhouse-server/clickhouse-server.log"}, errLogElsewhere
	}
	out := Log{Source: source, Lines: []LogLine{}}
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		out.Lines = append(out.Lines, LogLine{Time: strings.Replace(fmt.Sprint(r[0]), " ", "T", 1) + "Z", Severity: severityOf(fmt.Sprint(r[1])), Text: clip(redact(fmt.Sprint(r[2]), false))})
	}
	return out, nil
}

func (e *clickhouse) permissions(ctx context.Context) []Check {
	out := []Check{}
	for _, c := range []struct{ name, table, denied string }{
		{"Metrics", "system.asynchronous_metrics", "CPU and memory stay unknown."},
		{"Query statistics", "system.query_log", "There are no query figures."},
		{"Storage", "system.parts", "Sizes stay unknown."},
		{"Replication", "system.replicas", "Replication stays hidden."},
	} {
		if _, err := e.query(ctx, `SELECT count() FROM `+c.table+` WHERE 0`); err != nil {
			out = append(out, Check{Name: c.name, State: CheckWarning, Text: "Cannot read " + c.table + ". " + c.denied})
		} else {
			out = append(out, Check{Name: c.name, State: CheckOK, Text: "Can read " + c.table + "."})
		}
	}
	return out
}
