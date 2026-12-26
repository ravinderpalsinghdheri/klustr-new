package databases

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"net"
	"slices"
	"strconv"
	"strings"

	"github.com/go-sql-driver/mysql"
)

type mysqlEngine struct {
	in    Instance
	db    *sql.DB
	maria bool
	// digests is whether the server keeps statistics of its statements.
	digests bool
	// hidden is set once the account turned out not to see its replicas, so that
	// it is not refused, and counted as an error, at every reading.
	hidden bool
}

// readOnlyConnector makes every session of the monitor read-only.
type readOnlyConnector struct{ driver.Connector }

func (c readOnlyConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.Connector.Connect(ctx)
	if err != nil {
		return nil, err
	}
	if exec, ok := conn.(driver.ExecerContext); ok {
		if _, err := exec.ExecContext(ctx, "SET SESSION TRANSACTION READ ONLY", nil); err != nil {
			_ = conn.Close()
			return nil, err
		}
	}
	return conn, nil
}

func newMySQL(in Instance, secret string, dial dialFunc) (engine, error) {
	cfg := mysql.NewConfig()
	cfg.User, cfg.Passwd, cfg.DBName = in.User, secret, in.Database
	cfg.Net, cfg.Addr = "tcp", in.address()
	cfg.DialFunc = dial
	cfg.TLS = in.tlsConfig()
	cfg.Timeout, cfg.ReadTimeout, cfg.WriteTimeout = dialTimeout, collectTimeout, dialTimeout
	cfg.Logger = &mysql.NopLogger{}
	// Never in the clear: a server that asks for that gets nothing.
	cfg.AllowCleartextPasswords = false
	connector, err := mysql.NewConnector(cfg)
	if err != nil {
		return nil, err
	}
	db := sql.OpenDB(readOnlyConnector{connector})
	db.SetMaxOpenConns(2)
	return &mysqlEngine{in: in, db: db}, nil
}

func (e *mysqlEngine) close() { _ = e.db.Close() }

func mysqlProblem(err error) error {
	var my *mysql.MySQLError
	if errors.As(err, &my) {
		if slices.Contains([]uint16{1044, 1045, 1049, 1130, 1698, 1820, 1862, 3118}, my.Number) {
			return authError{errors.New(my.Message)}
		}
		return errors.New(my.Message)
	}
	return err
}

func (e *mysqlEngine) pairs(ctx context.Context, query string) (map[string]string, error) {
	rows, err := e.db.QueryContext(ctx, query)
	if err != nil {
		return nil, mysqlProblem(err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var k string
		var v sql.NullString
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[strings.ToLower(k)] = v.String
	}
	return out, rows.Err()
}

// records reads rows whose columns differ between versions.
func (e *mysqlEngine) records(ctx context.Context, query string) ([]map[string]string, error) {
	rows, err := e.db.QueryContext(ctx, query)
	if err != nil {
		return nil, mysqlProblem(err)
	}
	defer func() { _ = rows.Close() }()
	names, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []map[string]string{}
	for rows.Next() {
		values, into := make([]sql.NullString, len(names)), make([]any, len(names))
		for i := range values {
			into[i] = &values[i]
		}
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		record := map[string]string{}
		for i, name := range names {
			if values[i].Valid {
				record[name] = values[i].String
			}
		}
		out = append(out, record)
	}
	return out, rows.Err()
}

// either runs query, or older where the server does not know query.
func (e *mysqlEngine) either(ctx context.Context, query, older string) ([]map[string]string, error) {
	rows, err := e.db.QueryContext(ctx, query)
	var my *mysql.MySQLError
	if errors.As(err, &my) && my.Number == 1064 {
		return e.records(ctx, older)
	}
	if err != nil {
		return nil, mysqlProblem(err)
	}
	_ = rows.Close()
	return e.records(ctx, query)
}

// addressOnly marks a replica that is known from its connection alone.
const addressOnly = "known by its address only"

// replicas lists who replicates from here. Without the privilege for that, the
// sessions that send the binary log still tell.
func (e *mysqlEngine) replicas(ctx context.Context) ([]Peer, error) {
	var refused error
	if !e.hidden {
		records, err := e.either(ctx, `SHOW REPLICAS`, `SHOW SLAVE HOSTS`)
		if err == nil {
			out := []Peer{}
			for _, p := range records {
				id := firstOf(p, "Server_Id", "Server_id")
				peer := Peer{Name: p["Host"], Addr: p["Host"], Role: "replica", State: "connected", Healthy: true, Detail: "server id " + id}
				if peer.Name == "" {
					peer.Name = "id:" + id
				} else if p["Port"] != "" {
					peer.Addr = net.JoinHostPort(peer.Addr, p["Port"])
				}
				out = append(out, peer)
			}
			return out, nil
		}
		refused, e.hidden = err, true
	}
	records, err := e.records(ctx, `SELECT HOST AS host FROM information_schema.PROCESSLIST WHERE COMMAND LIKE 'Binlog Dump%'`)
	if err != nil {
		if refused != nil {
			err = refused
		}
		return nil, err
	}
	out := []Peer{}
	for _, p := range records {
		host := p["host"]
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		out = append(out, Peer{Name: host, Addr: host, Role: "replica", State: "connected", Healthy: true, Detail: addressOnly})
	}
	return out, nil
}

func (e *mysqlEngine) detect(ctx context.Context) (string, error) {
	var version string
	if err := e.db.QueryRowContext(ctx, `SELECT VERSION()`).Scan(&version); err != nil {
		return "", mysqlProblem(err)
	}
	e.maria = strings.Contains(strings.ToLower(version), "mariadb")
	var on string
	e.digests = e.db.QueryRowContext(ctx, `SELECT @@performance_schema`).Scan(&on) == nil && on == "1"
	return version, nil
}

const noDigests = "performance_schema is off on this server, so it keeps no figures of its queries."

func (e *mysqlEngine) collect(ctx context.Context, r *reading) error {
	version, err := e.detect(ctx)
	if err != nil {
		return err
	}
	r.Version, _, _ = strings.Cut(version, "-")
	if e.maria {
		r.Version += " MariaDB"
	}
	status, err := e.pairs(ctx, `SHOW GLOBAL STATUS`)
	if err != nil {
		return err
	}
	vars, err := e.pairs(ctx, `SHOW GLOBAL VARIABLES WHERE Variable_name IN ('max_connections', 'datadir', 'log_bin', 'server_uuid', 'server_id', 'hostname', 'read_only', 'super_read_only', 'gtid_mode', 'wsrep_on', 'wsrep_cluster_name', 'report_host')`)
	if err != nil {
		return err
	}
	r.DataDir = vars["datadir"]
	gauges := map[string]string{
		"uptime_s": "uptime", "connections": "threads_connected", "connections_active": "threads_running", "blocked": "innodb_row_lock_current_waits",
		"lock_wait_ms": "innodb_row_lock_time_avg",
	}
	for metric, name := range gauges {
		if v, ok := status[name]; ok {
			r.gauge(metric, atof(v))
		}
	}
	r.gauge("connections_max", atof(vars["max_connections"]))
	counters := map[string][]string{
		"queries": {"questions"}, "transactions": {"com_commit", "com_rollback"}, "slow": {"slow_queries"}, "cache_hits": {"innodb_buffer_pool_read_requests"},
		"cache_misses": {"innodb_buffer_pool_reads"}, "db_rx": {"bytes_received"}, "db_tx": {"bytes_sent"}, "new_connections": {"connections"},
		"rows_read": {"innodb_rows_read"}, "rows_written": {"innodb_rows_inserted", "innodb_rows_updated", "innodb_rows_deleted"},
		"deadlocks": {"innodb_deadlocks"},
	}
	for counter, names := range counters {
		sum, found := 0.0, false
		for _, name := range names {
			if v, ok := status[name]; ok {
				sum, found = sum+atof(v), true
			}
		}
		if found {
			r.counter(counter, sum)
		}
	}
	// Requests count the pages found, reads those that were not.
	r.counters["cache_hits"] = max(0, r.counters["cache_hits"]-r.counters["cache_misses"])
	if _, ok := r.counters["deadlocks"]; !ok {
		var n float64
		if err := e.db.QueryRowContext(ctx, `SELECT COUNT FROM information_schema.INNODB_METRICS WHERE NAME = 'lock_deadlocks'`).Scan(&n); err == nil {
			r.counter("deadlocks", n)
		} else {
			r.note("deadlocks", "Needs the PROCESS privilege.")
		}
	}
	if e.digests {
		var calls, ms, failed float64
		err := e.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(COUNT_STAR), 0), COALESCE(SUM(SUM_TIMER_WAIT), 0) / 1e9, COALESCE(SUM(SUM_ERRORS), 0)
FROM performance_schema.events_statements_summary_global_by_event_name WHERE EVENT_NAME LIKE 'statement/sql/%'`).Scan(&calls, &ms, &failed)
		if err == nil {
			r.counter("timed_queries", calls)
			r.counter("query_ms", ms)
			r.counter("errors", failed)
		} else {
			r.note("latency_ms", "Needs SELECT on performance_schema.")
			r.note("errors_ps", "Needs SELECT on performance_schema.")
		}
	} else {
		r.note("latency_ms", noDigests)
		r.note("errors_ps", noDigests)
	}
	var databases float64
	if e.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('mysql', 'sys', 'information_schema', 'performance_schema')`).Scan(&databases) == nil {
		r.gauge("databases", databases)
	}
	if r.slow {
		var size sql.NullFloat64
		if e.db.QueryRowContext(ctx, `SELECT SUM(DATA_LENGTH + INDEX_LENGTH) FROM information_schema.TABLES`).Scan(&size) == nil && size.Valid {
			r.gauge("size_bytes", size.Float64)
		}
		if vars["log_bin"] == "ON" {
			if logs, err := e.records(ctx, `SHOW BINARY LOGS`); err == nil {
				sum := 0.0
				for _, l := range logs {
					sum += atof(l["File_size"])
				}
				r.gauge("wal_bytes", sum)
			} else {
				r.note("wal_bytes", "Needs REPLICATION CLIENT.")
			}
		}
	}
	var longest sql.NullFloat64
	if e.db.QueryRowContext(ctx, `SELECT MAX(TIME) FROM information_schema.PROCESSLIST WHERE COMMAND = 'Query' AND USER <> 'system user' AND ID <> CONNECTION_ID()`).Scan(&longest) == nil {
		r.gauge("longest_query_s", longest.Float64)
	}
	return e.replication(ctx, r, status, vars)
}

func (e *mysqlEngine) replicaStatus(ctx context.Context) ([]map[string]string, error) {
	rows, err := e.either(ctx, `SHOW REPLICA STATUS`, `SHOW SLAVE STATUS`)
	// The old and the new names mean the same.
	for _, r := range rows {
		for k, v := range r {
			k = strings.ReplaceAll(strings.ReplaceAll(k, "Master", "Source"), "Slave", "Replica")
			r[k] = v
		}
	}
	return rows, err
}

func (e *mysqlEngine) replication(ctx context.Context, r *reading, status, vars map[string]string) error {
	rep := &r.Replication
	rep.Role = "standalone"
	for _, name := range []string{vars["hostname"], vars["report_host"], vars["server_uuid"], "id:" + vars["server_id"]} {
		if name != "" {
			rep.Self = append(rep.Self, name)
		}
	}
	if status["wsrep_ready"] != "" && atof(status["wsrep_cluster_size"]) > 0 {
		rep.Kind, rep.Role, rep.Mode = "Galera Cluster", "node", "synchronous"
		rep.Key = "galera-" + status["wsrep_cluster_state_uuid"]
		broken := 0.0
		if status["wsrep_cluster_status"] != "Primary" || status["wsrep_ready"] != "ON" {
			broken, rep.Problem = 1, "The node is "+status["wsrep_local_state_comment"]+" in a "+status["wsrep_cluster_status"]+" component."
		}
		r.gauge("replication_broken", broken)
		r.gauge("galera_nodes", atof(status["wsrep_cluster_size"]))
		r.gauge("galera_flow_control", atof(status["wsrep_flow_control_paused"])*100)
		for _, addr := range strings.Split(status["wsrep_incoming_addresses"], ",") {
			// Without an address of its own a node gives port 0.
			addr = strings.TrimSuffix(strings.TrimSpace(addr), ":0")
			if host, _, err := net.SplitHostPort(addr); addr != "" && addr != "AUTO" && addr != vars["hostname"] && (err != nil || host != vars["hostname"]) {
				rep.Peers = append(rep.Peers, Peer{Name: addr, Addr: addr, Role: "node", State: "synced", Healthy: true})
			}
		}
		return nil
	}
	replicas, err := e.replicaStatus(ctx)
	if err != nil {
		rep.Problem = "Replication is hidden from this account. Grant it REPLICATION CLIENT, or REPLICA MONITOR on MariaDB."
		r.note("replication_lag_s", rep.Problem)
		return nil
	}
	if len(replicas) > 0 {
		s := replicas[0]
		rep.Kind, rep.Role = "Binary log replication", "replica"
		rep.Upstream = net.JoinHostPort(s["Source_Host"], s["Source_Port"])
		rep.Mode = "asynchronous"
		if s["Source_UUID"] != "" {
			rep.Key = "mysql-" + s["Source_UUID"]
		}
		broken := 0.0
		if s["Replica_IO_Running"] != "Yes" || s["Replica_SQL_Running"] != "Yes" {
			broken = 1
			rep.Problem = "I/O thread: " + s["Replica_IO_Running"] + ", SQL thread: " + s["Replica_SQL_Running"] + "."
			for _, k := range []string{"Last_IO_Error", "Last_SQL_Error"} {
				if s[k] != "" {
					rep.Problem += " " + redact(s[k], false)
				}
			}
		}
		r.gauge("replication_broken", broken)
		// Not there while the replica cannot tell.
		if lag, err := strconv.ParseFloat(s["Seconds_Behind_Source"], 64); err == nil {
			r.gauge("replication_lag_s", lag)
		}
	}
	peers, err := e.replicas(ctx)
	if err != nil {
		return nil
	}
	rep.Peers = append(rep.Peers, peers...)
	if len(rep.Peers) > 0 && rep.Role == "standalone" {
		rep.Kind, rep.Role, rep.Mode = "Binary log replication", "primary", "asynchronous"
		if status["rpl_semi_sync_source_status"] == "ON" || status["rpl_semi_sync_master_status"] == "ON" {
			rep.Mode = "semi-synchronous"
		}
		if vars["server_uuid"] != "" {
			rep.Key = "mysql-" + vars["server_uuid"]
		}
	}
	return nil
}

func firstOf(m map[string]string, keys ...string) string {
	for _, k := range keys {
		if m[k] != "" {
			return m[k]
		}
	}
	return ""
}

func (e *mysqlEngine) table(ctx context.Context, t Table, query string) Table {
	rows, err := e.db.QueryContext(ctx, query)
	if err != nil {
		t.Note = mysqlProblem(err).Error()
		return t
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		values, into := make([]sql.NullString, len(t.Columns)), make([]any, len(t.Columns))
		for i := range values {
			into[i] = &values[i]
		}
		if err := rows.Scan(into...); err != nil {
			t.Note = err.Error()
			return t
		}
		cells := make([]any, len(values))
		for i, v := range values {
			if v.Valid {
				cells[i] = typed(v.String, t.Columns[i].Kind)
			}
		}
		t.Rows = append(t.Rows, cells)
	}
	if err := rows.Err(); err != nil {
		t.Note = mysqlProblem(err).Error()
	}
	return t
}

// typed reads a value that arrived as text.
func typed(v, kind string) any {
	switch kind {
	case kindText:
		return v
	case kindCode:
		return redact(v, true)
	case kindTime:
		if v == "" || strings.HasPrefix(v, "0000") {
			return nil
		}
		return strings.Replace(strings.TrimSuffix(v, "Z"), " ", "T", 1) + "Z"
	default:
		f, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return nil
		}
		return f
	}
}

func (e *mysqlEngine) section(ctx context.Context, name string) ([]Table, error) {
	if _, err := e.detect(ctx); err != nil {
		return nil, err
	}
	sessions := e.table(ctx, newTable("Sessions", "ID:number", "User", "Client", "Database", "Command", "For:seconds", "State", "Query:code"),
		`SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, INFO FROM information_schema.PROCESSLIST WHERE ID <> CONNECTION_ID() ORDER BY TIME DESC LIMIT 500`)
	switch name {
	case "queries":
		out := []Table{}
		if !e.digests {
			out = append(out, unavailable("Top queries", noDigests))
		} else {
			columns := []string{"Query:code", "Database", "Calls:number", "Total time:ms", "Average:ms", "Slowest:ms", "Rows examined:number", "Rows sent:number", "Errors:number", "Without index:number", "Last seen:time"}
			query := `SELECT DIGEST_TEXT, SCHEMA_NAME, COUNT_STAR, SUM_TIMER_WAIT / 1e9, AVG_TIMER_WAIT / 1e9, MAX_TIMER_WAIT / 1e9, SUM_ROWS_EXAMINED, SUM_ROWS_SENT, SUM_ERRORS, SUM_NO_INDEX_USED, CONVERT_TZ(LAST_SEEN, @@session.time_zone, '+00:00')
FROM performance_schema.events_statements_summary_by_digest WHERE DIGEST_TEXT IS NOT NULL AND DIGEST_TEXT NOT LIKE '%performance_schema%' AND DIGEST_TEXT NOT LIKE 'SHOW %' ORDER BY `
			out = append(out,
				e.table(ctx, newTable("Top queries by total time", columns...), query+`SUM_TIMER_WAIT DESC LIMIT 25`),
				e.table(ctx, newTable("Slowest queries on average", columns...), query+`AVG_TIMER_WAIT DESC LIMIT 25`))
		}
		running := sessions
		running.Title, running.Rows = "Running now", [][]any{}
		for _, row := range sessions.Rows {
			if row[4] == "Query" || row[4] == "Execute" {
				running.Rows = append(running.Rows, row)
			}
		}
		locks := newTable("Blocked by locks", "Waiting transaction", "Blocked by", "Waiting for:seconds", "Query:code")
		if e.maria {
			locks = e.table(ctx, locks, `SELECT w.trx_mysql_thread_id, b.trx_mysql_thread_id, TIMESTAMPDIFF(SECOND, w.trx_wait_started, NOW()), w.trx_query
FROM information_schema.INNODB_LOCK_WAITS l JOIN information_schema.INNODB_TRX w ON w.trx_id = l.requesting_trx_id JOIN information_schema.INNODB_TRX b ON b.trx_id = l.blocking_trx_id`)
		} else {
			locks = e.table(ctx, locks, `SELECT w.trx_mysql_thread_id, b.trx_mysql_thread_id, TIMESTAMPDIFF(SECOND, w.trx_wait_started, NOW()), w.trx_query
FROM performance_schema.data_lock_waits l JOIN information_schema.INNODB_TRX w ON w.trx_id = l.REQUESTING_ENGINE_TRANSACTION_ID JOIN information_schema.INNODB_TRX b ON b.trx_id = l.BLOCKING_ENGINE_TRANSACTION_ID`)
		}
		return append(out, running, locks), nil
	case "connections":
		return []Table{sessions}, nil
	case "replication":
		out := []Table{}
		replicas, err := e.replicaStatus(ctx)
		if err != nil {
			out = append(out, unavailable("Replica status", err.Error()))
		}
		for _, s := range replicas {
			t := newTable("Replica status", "Property", "Value")
			for _, k := range []string{
				"Source_Host", "Source_Port", "Replica_IO_Running", "Replica_SQL_Running", "Replica_IO_State", "Seconds_Behind_Source", "Source_Log_File",
				"Read_Source_Log_Pos", "Relay_Source_Log_File", "Exec_Source_Log_Pos", "Retrieved_Gtid_Set", "Executed_Gtid_Set", "Gtid_IO_Pos", "Last_IO_Error", "Last_SQL_Error",
			} {
				if v, ok := s[k]; ok && v != "" {
					if strings.HasSuffix(k, "_Error") {
						v = redact(v, false)
					}
					t.add(strings.ReplaceAll(k, "_", " "), v)
				}
			}
			out = append(out, t)
		}
		peers := newTable("Replicas connected here", "Name", "Address", "Detail")
		connected, err := e.replicas(ctx)
		if err != nil {
			peers.Note = err.Error()
		}
		for _, p := range connected {
			peers.add(p.Name, p.Addr, p.Detail)
		}
		logs := newTable("Binary logs", "File", "Size:bytes")
		if records, err := e.records(ctx, `SHOW BINARY LOGS`); err != nil {
			logs.Note = err.Error()
		} else {
			for _, l := range records {
				logs.add(l["Log_name"], atof(l["File_size"]))
			}
		}
		out = append(out, peers, logs)
		if galera, err := e.pairs(ctx, `SHOW GLOBAL STATUS LIKE 'wsrep_%'`); err == nil && len(galera) > 0 {
			t := newTable("Galera", "Property", "Value")
			for _, k := range []string{"wsrep_cluster_size", "wsrep_cluster_status", "wsrep_local_state_comment", "wsrep_ready", "wsrep_connected", "wsrep_flow_control_paused", "wsrep_local_recv_queue", "wsrep_local_send_queue", "wsrep_local_cert_failures", "wsrep_incoming_addresses"} {
				if galera[k] != "" {
					t.add(k, galera[k])
				}
			}
			if len(t.Rows) > 0 {
				out = append(out, t)
			}
		}
		return out, nil
	case "storage":
		return []Table{
			e.table(ctx, newTable("Databases", "Database", "Size:bytes", "Data:bytes", "Indexes:bytes", "Tables:number"),
				`SELECT TABLE_SCHEMA, SUM(DATA_LENGTH + INDEX_LENGTH), SUM(DATA_LENGTH), SUM(INDEX_LENGTH), COUNT(*) FROM information_schema.TABLES WHERE TABLE_TYPE = 'BASE TABLE' GROUP BY TABLE_SCHEMA ORDER BY 2 DESC`),
			e.table(ctx, newTable("Largest tables", "Table", "Total:bytes", "Data:bytes", "Indexes:bytes", "Rows (estimate):number", "Reusable:bytes", "Engine"),
				`SELECT CONCAT(TABLE_SCHEMA, '.', TABLE_NAME), DATA_LENGTH + INDEX_LENGTH, DATA_LENGTH, INDEX_LENGTH, TABLE_ROWS, DATA_FREE, ENGINE FROM information_schema.TABLES WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY 2 DESC LIMIT 50`),
		}, nil
	case "configuration":
		return []Table{e.table(ctx, newTable("Settings", "Setting", "Value"), `SHOW GLOBAL VARIABLES WHERE Variable_name IN
('max_connections', 'innodb_buffer_pool_size', 'innodb_log_file_size', 'innodb_redo_log_capacity', 'innodb_flush_log_at_trx_commit', 'sync_binlog', 'log_bin', 'binlog_format', 'gtid_mode',
 'slow_query_log', 'long_query_time', 'wait_timeout', 'tmp_table_size', 'max_heap_table_size', 'table_open_cache', 'read_only', 'super_read_only', 'performance_schema', 'require_secure_transport',
 'datadir', 'log_error', 'slow_query_log_file', 'character_set_server', 'collation_server')`)}, nil
	case "backups":
		return []Table{}, nil
	default:
		return nil, errors.New("unknown section")
	}
}

func (e *mysqlEngine) logs(ctx context.Context, kind string, lines int) (Log, error) {
	if kind != LogServer {
		name := "slow_query_log_file"
		vars, err := e.pairs(ctx, `SHOW GLOBAL VARIABLES WHERE Variable_name IN ('slow_query_log', 'slow_query_log_file', 'datadir')`)
		if err != nil {
			return Log{}, err
		}
		if vars["slow_query_log"] != "ON" {
			return Log{Lines: []LogLine{}, Note: "slow_query_log is off on this server."}, nil
		}
		return Log{Source: absolute(vars["datadir"], vars[name])}, errLogElsewhere
	}
	rows, err := e.db.QueryContext(ctx, `SELECT DATE_FORMAT(CONVERT_TZ(LOGGED, @@session.time_zone, '+00:00'), '%Y-%m-%dT%H:%i:%s.%fZ'), PRIO, CONCAT('[', SUBSYSTEM, '] ', DATA) FROM performance_schema.error_log ORDER BY LOGGED DESC LIMIT `+strconv.Itoa(lines))
	if err == nil {
		defer func() { _ = rows.Close() }()
		out := Log{Source: "performance_schema.error_log", Lines: []LogLine{}}
		for rows.Next() {
			var l LogLine
			if err := rows.Scan(&l.Time, &l.Severity, &l.Text); err != nil {
				return out, err
			}
			l.Severity = severityOf(l.Severity)
			out.Lines = append(out.Lines, l)
		}
		slices.Reverse(out.Lines)
		return out, rows.Err()
	}
	vars, err := e.pairs(ctx, `SHOW GLOBAL VARIABLES WHERE Variable_name IN ('log_error', 'datadir')`)
	if err != nil {
		return Log{}, err
	}
	if vars["log_error"] == "" || vars["log_error"] == "stderr" {
		return Log{}, errLogElsewhere
	}
	return Log{Source: absolute(vars["datadir"], vars["log_error"])}, errLogElsewhere
}

func absolute(dir, path string) string {
	if path == "" || strings.HasPrefix(path, "/") {
		return path
	}
	return strings.TrimRight(dir, "/") + "/" + strings.TrimPrefix(path, "./")
}

func (e *mysqlEngine) permissions(ctx context.Context) []Check {
	out := []Check{}
	grants, err := e.db.QueryContext(ctx, `SHOW GRANTS`)
	text := ""
	if err == nil {
		defer func() { _ = grants.Close() }()
		for grants.Next() {
			var line string
			if grants.Scan(&line) == nil {
				text += strings.ToUpper(line) + "\n"
			}
		}
	}
	if strings.Contains(text, "ALL PRIVILEGES ON *.*") || strings.Contains(text, "SUPER") {
		out = append(out, Check{Name: "Account", State: CheckWarning, Text: "The account can change everything. One with only PROCESS, REPLICATION CLIENT and SELECT is enough and safer."})
	}
	var n int
	if err := e.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM information_schema.INNODB_METRICS`).Scan(&n); err != nil {
		out = append(out, Check{Name: "Sessions and locks", State: CheckWarning, Text: "Without PROCESS, other sessions, locks and deadlocks stay hidden."})
	} else {
		out = append(out, Check{Name: "Sessions and locks", State: CheckOK, Text: "The account has PROCESS."})
	}
	if _, err := e.replicaStatus(ctx); err != nil {
		out = append(out, Check{Name: "Replication", State: CheckWarning, Text: "Without REPLICATION CLIENT, replication stays hidden."})
	} else {
		out = append(out, Check{Name: "Replication", State: CheckOK, Text: "The account sees replication."})
	}
	if !e.digests {
		out = append(out, Check{Name: "Query statistics", State: CheckWarning, Text: noDigests})
	} else if err := e.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM performance_schema.events_statements_summary_by_digest`).Scan(&n); err != nil {
		out = append(out, Check{Name: "Query statistics", State: CheckWarning, Text: "Needs SELECT on performance_schema."})
	} else {
		out = append(out, Check{Name: "Query statistics", State: CheckOK, Text: "performance_schema can be read."})
	}
	return out
}
