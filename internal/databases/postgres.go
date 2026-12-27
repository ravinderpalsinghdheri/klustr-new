package databases

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

const appName = "klustr-monitor"

func newEngine(in Instance, secret string, dial dialFunc) (engine, error) {
	switch in.Engine {
	case Postgres:
		return newPostgres(in, secret, dial)
	case MySQL, MariaDB:
		return newMySQL(in, secret, dial)
	case Redis:
		return newRedis(in, secret, dial), nil
	case ClickHouse:
		return newClickHouse(in, secret, dial), nil
	case MongoDB:
		return newMongoDB(in, secret, dial), nil
	default:
		return nil, fmt.Errorf("unknown engine %q", in.Engine)
	}
}

func (in Instance) tlsConfig() *tls.Config {
	switch in.TLS {
	case TLSRequire:
		return &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12} // #nosec G402 -- The user chose encryption without a check.
	case TLSVerify:
		return &tls.Config{ServerName: in.Host, MinVersion: tls.VersionTLS12}
	default:
		return nil
	}
}

type postgres struct {
	in   Instance
	pool *pgxpool.Pool
	// statements is the schema of pg_stat_statements, "" without it.
	statements string
	version    int
}

func newPostgres(in Instance, secret string, dial dialFunc) (engine, error) {
	cfg, err := pgxpool.ParseConfig("host=placeholder sslmode=disable")
	if err != nil {
		return nil, err
	}
	c := cfg.ConnConfig
	c.Host, c.Port, c.User, c.Password, c.Database = in.Host, uint16(in.Port), in.User, secret, in.Database
	if c.Database == "" {
		c.Database = "postgres"
	}
	c.TLSConfig, c.Fallbacks = in.tlsConfig(), nil
	c.DialFunc = pgconn.DialFunc(dial)
	// The other end of a tunnel resolves the name.
	c.LookupFunc = func(_ context.Context, host string) ([]string, error) { return []string{host}, nil }
	c.ConnectTimeout = dialTimeout
	c.RuntimeParams = map[string]string{
		"application_name": appName, "default_transaction_read_only": "on", "statement_timeout": "10000", "lock_timeout": "1000",
	}
	// Poolers such as PgBouncer do not know prepared statements.
	c.DefaultQueryExecMode = pgx.QueryExecModeExec
	cfg.MaxConns, cfg.MinConns = 2, 0
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		return nil, err
	}
	return &postgres{in: in, pool: pool}, nil
}

func (p *postgres) close() { go p.pool.Close() }

func pgProblem(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		text := errors.New(pg.Message)
		if strings.HasPrefix(pg.Code, "28") || pg.Code == "3D000" {
			return authError{text}
		}
		return text
	}
	// Without the user and the database, which pgx puts in front.
	var connect *pgconn.ConnectError
	if errors.As(err, &connect) && connect.Unwrap() != nil {
		return connect.Unwrap()
	}
	return err
}

func (p *postgres) row(ctx context.Context, sql string, into ...any) error {
	return pgProblem(p.pool.QueryRow(ctx, sql).Scan(into...))
}

func (p *postgres) collect(ctx context.Context, r *reading) error {
	var version string
	var started time.Time
	var recovering bool
	var maxConns float64
	if err := p.row(ctx, `SELECT current_setting('server_version'), current_setting('server_version_num')::int, pg_postmaster_start_time(), pg_is_in_recovery(), current_setting('max_connections')::float8`,
		&version, &p.version, &started, &recovering, &maxConns); err != nil {
		return err
	}
	r.Version, _, _ = strings.Cut(version, " ")
	r.gauge("uptime_s", time.Since(started).Seconds())
	r.gauge("connections_max", maxConns)
	if p.row(ctx, `SELECT current_setting('data_directory', true)`, &r.DataDir) != nil {
		r.DataDir = ""
	}

	var total, active, idle, idleTx, blocked, slow, longestQuery, longestTx float64
	var hidden bool
	if err := p.row(ctx, `
SELECT count(*)::float8, count(*) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid())::float8, count(*) FILTER (WHERE state = 'idle')::float8,
 count(*) FILTER (WHERE state LIKE 'idle in transaction%')::float8, count(*) FILTER (WHERE wait_event_type = 'Lock')::float8,
 count(*) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid() AND now() - query_start > interval '1 second')::float8,
 coalesce(extract(epoch FROM max(now() - query_start) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid())), 0)::float8,
 coalesce(extract(epoch FROM max(now() - xact_start) FILTER (WHERE pid <> pg_backend_pid())), 0)::float8,
 NOT pg_has_role(current_user, 'pg_read_all_stats', 'member')
FROM pg_stat_activity WHERE backend_type = 'client backend'`,
		&total, &active, &idle, &idleTx, &blocked, &slow, &longestQuery, &longestTx, &hidden); err != nil {
		return err
	}
	if hidden {
		// This much is open to everyone.
		if err := p.row(ctx, `SELECT sum(numbackends)::float8 FROM pg_stat_database`, &total); err != nil {
			return err
		}
		why := "The account does not see other sessions. Grant it pg_monitor."
		for _, m := range []string{"connections_active", "connections_idle", "blocked", "slow_queries", "longest_query_s"} {
			r.note(m, why)
		}
	} else {
		r.gauge("connections_active", active)
		r.gauge("connections_idle", idle)
		r.gauge("connections_idle_tx", idleTx)
		r.gauge("blocked", blocked)
		r.gauge("slow_queries", slow)
		r.gauge("longest_query_s", max(0, longestQuery))
		r.gauge("longest_tx_s", max(0, longestTx))
	}

	r.gauge("connections", total)

	var xacts, hits, reads, deadlocks, temp, fetched, written, databases float64
	if err := p.row(ctx, `
SELECT sum(xact_commit + xact_rollback)::float8, sum(blks_hit)::float8, sum(blks_read)::float8, sum(deadlocks)::float8, sum(temp_bytes)::float8,
 sum(tup_fetched)::float8, sum(tup_inserted + tup_updated + tup_deleted)::float8, (SELECT count(*) FROM pg_database WHERE NOT datistemplate)::float8
FROM pg_stat_database`, &xacts, &hits, &reads, &deadlocks, &temp, &fetched, &written, &databases); err != nil {
		return err
	}
	r.counter("transactions", xacts)
	r.counter("cache_hits", hits)
	r.counter("cache_misses", reads)
	r.counter("deadlocks", deadlocks)
	r.counter("rows_read", fetched)
	r.counter("rows_written", written)
	r.gauge("temp_bytes", temp)
	r.gauge("databases", databases)
	if r.slow {
		// Walks the files of every database.
		var size, wal float64
		if err := p.row(ctx, `SELECT sum(pg_database_size(oid))::float8 FROM pg_database WHERE has_database_privilege(oid, 'CONNECT')`, &size); err == nil {
			r.gauge("size_bytes", size)
		} else {
			r.note("size_bytes", err.Error())
		}
		if err := p.row(ctx, `SELECT coalesce(sum(size), 0)::float8 FROM pg_ls_waldir()`, &wal); err == nil {
			r.gauge("wal_bytes", wal)
		} else {
			r.note("wal_bytes", "Needs the role pg_monitor.")
		}
	}

	p.findStatements(ctx)
	if p.statements != "" {
		column := "total_exec_time"
		if p.version < 130000 {
			column = "total_time"
		}
		var calls, ms float64
		if err := p.row(ctx, `SELECT coalesce(sum(calls), 0)::float8, coalesce(sum(`+column+`), 0)::float8 FROM `+p.statements+`.pg_stat_statements`, &calls, &ms); err == nil {
			r.counter("queries", calls)
			r.counter("timed_queries", calls)
			r.counter("query_ms", ms)
		} else {
			r.note("qps", err.Error())
			r.note("latency_ms", err.Error())
		}
	} else {
		why := "Needs the extension pg_stat_statements in the database this application signs in to."
		r.note("qps", why)
		r.note("latency_ms", why)
	}
	r.note("errors_ps", "PostgreSQL does not count failed queries.")
	return p.replication(ctx, r, recovering)
}

func (p *postgres) findStatements(ctx context.Context) {
	var schema string
	p.statements = ""
	if p.row(ctx, `SELECT quote_ident(n.nspname) FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'`, &schema) == nil {
		p.statements = schema
	}
}

func (p *postgres) replication(ctx context.Context, r *reading, recovering bool) error {
	rep := &r.Replication
	rep.Role = "standalone"
	var key string
	if p.row(ctx, `SELECT system_identifier::text FROM pg_control_system()`, &key) == nil {
		rep.Key = key
	}
	var addr *string
	if p.row(ctx, `SELECT host(inet_server_addr())`, &addr) == nil && addr != nil {
		rep.Self = append(rep.Self, *addr)
	}
	var name string
	if p.row(ctx, `SELECT current_setting('cluster_name')`, &name) == nil && name != "" {
		rep.Self = append(rep.Self, name)
	}
	if recovering {
		rep.Role, rep.Kind = "replica", "Streaming replication"
		var lag, behind *float64
		if err := p.row(ctx, `
SELECT CASE WHEN pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0 ELSE extract(epoch FROM now() - pg_last_xact_replay_timestamp()) END::float8,
 pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn())::float8`, &lag, &behind); err != nil {
			return err
		}
		var status, host, slot, own *string
		var port *int32
		err := p.row(ctx, `
SELECT status, sender_host, sender_port, slot_name, substring(conninfo from 'application_name=([^ '']+)') FROM pg_stat_wal_receiver`, &status, &host, &port, &slot, &own)
		if own != nil {
			// The name the primary lists it by.
			rep.Self = append(rep.Self, *own)
		}
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			rep.Problem = "The WAL receiver is not running."
			r.gauge("replication_broken", 1)
		case err != nil:
			return err
		case status == nil:
			rep.Problem = "Needs the role pg_monitor to see the WAL receiver."
		default:
			broken := 0.0
			if *status != "streaming" {
				broken, rep.Problem = 1, "The WAL receiver is "+*status+"."
			}
			r.gauge("replication_broken", broken)
			if host != nil && port != nil {
				rep.Upstream = net.JoinHostPort(*host, fmt.Sprint(*port))
			}
		}
		// Without a receiver everything received is replayed, which is no lag of zero.
		if lag != nil && r.Metrics["replication_broken"] == 0 {
			r.gauge("replication_lag_s", *lag)
		}
		if behind != nil {
			r.gauge("replication_lag_bytes", *behind)
		}
		return nil
	}

	var wal float64
	if err := p.row(ctx, `SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::float8`, &wal); err != nil {
		return err
	}
	r.counter("wal", wal)
	rows, err := p.pool.Query(ctx, `
SELECT coalesce(application_name, ''), client_addr, coalesce(state, ''), coalesce(sync_state, ''), extract(epoch FROM replay_lag)::float8,
 pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::float8 FROM pg_stat_replication
WHERE coalesce(state, '') <> 'backup' AND coalesce(application_name, '') NOT IN ('pg_basebackup', 'pg_receivewal') ORDER BY application_name`)
	if err != nil {
		return pgProblem(err)
	}
	defer rows.Close()
	modes := map[string]bool{}
	worst, worstBytes, broken := 0.0, 0.0, 0.0
	for rows.Next() {
		var peer Peer
		var client *netip.Addr
		var sync string
		if err := rows.Scan(&peer.Name, &client, &peer.State, &sync, &peer.LagSeconds, &peer.LagBytes); err != nil {
			return pgProblem(err)
		}
		if client != nil {
			peer.Addr = client.String()
		}
		peer.Role, peer.Detail, peer.Healthy = "replica", sync, peer.State == "streaming" || peer.State == "backup"
		if peer.State == "" {
			// Hidden from an account without pg_monitor.
			peer.Healthy, peer.State = true, "unknown"
		} else if !peer.Healthy {
			broken = 1
		}
		if peer.LagSeconds != nil {
			worst = max(worst, *peer.LagSeconds)
		}
		if peer.LagBytes != nil {
			worstBytes = max(worstBytes, *peer.LagBytes)
		}
		modes[sync] = true
		rep.Peers = append(rep.Peers, peer)
	}
	if err := rows.Err(); err != nil {
		return pgProblem(err)
	}
	if len(rep.Peers) > 0 {
		rep.Role, rep.Kind, rep.Mode = "primary", "Streaming replication", "asynchronous"
		if modes["sync"] || modes["quorum"] {
			rep.Mode = "synchronous"
		} else if modes[""] {
			rep.Mode, rep.Problem = "", "Needs the role pg_monitor to see the state of the standbys."
		}
		r.gauge("replication_lag_s", worst)
		r.gauge("replication_lag_bytes", worstBytes)
		r.gauge("replication_broken", broken)
	}
	var waiting float64
	if p.row(ctx, `SELECT count(*)::float8 FROM pg_replication_slots WHERE NOT active`, &waiting) == nil {
		r.gauge("inactive_slots", waiting)
	}
	return nil
}

// cell turns what pgx returns into something JSON and a table can hold.
func cell(v any) any {
	switch v := v.(type) {
	case nil, string, bool, int, int16, int32, int64, float32, float64, uint32:
		return v
	case time.Time:
		return stamp(v)
	case netip.Prefix:
		return v.Addr().String()
	case netip.Addr:
		return v.String()
	case pgtype.Numeric:
		f, err := v.Float64Value()
		if err != nil || !f.Valid {
			return nil
		}
		return f.Float64
	case *big.Int:
		return v.String()
	case []byte:
		return string(v)
	default:
		return fmt.Sprint(v)
	}
}

// table runs sql, whose columns match those of t. Statements in a code column
// lose their values.
func (p *postgres) table(ctx context.Context, t Table, sql string) Table {
	rows, err := p.pool.Query(ctx, sql)
	if err != nil {
		t.Note = pgProblem(err).Error()
		return t
	}
	defer rows.Close()
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			t.Note = err.Error()
			return t
		}
		for i := range values {
			values[i] = cell(values[i])
			if text, ok := values[i].(string); ok && t.Columns[i].Kind == kindCode {
				values[i] = redact(text, false)
			}
		}
		t.Rows = append(t.Rows, values)
	}
	if err := rows.Err(); err != nil {
		t.Note = pgProblem(err).Error()
	}
	return t
}

func (p *postgres) section(ctx context.Context, name string) ([]Table, error) {
	if err := p.row(ctx, `SELECT current_setting('server_version_num')::int`, &p.version); err != nil {
		return nil, err
	}
	switch name {
	case "queries":
		p.findStatements(ctx)
		out := []Table{}
		if p.statements == "" {
			out = append(out, unavailable("Top queries", "Needs the extension pg_stat_statements in the database this application signs in to."))
		} else {
			total, mean := "total_exec_time", "mean_exec_time"
			if p.version < 130000 {
				total, mean = "total_time", "mean_time"
			}
			columns := []string{"Query:code", "Database", "Calls:number", "Total time:ms", "Average:ms", "Rows:number", "Cache hits:percent"}
			query := `SELECT s.query, d.datname, s.calls, s.` + total + `, s.` + mean + `, s.rows,
 100.0 * s.shared_blks_hit / nullif(s.shared_blks_hit + s.shared_blks_read, 0)::float8
 FROM ` + p.statements + `.pg_stat_statements s LEFT JOIN pg_database d ON d.oid = s.dbid WHERE s.query NOT LIKE '%pg_stat_%' ORDER BY s.`
			out = append(out,
				p.table(ctx, newTable("Top queries by total time", columns...), query+total+` DESC LIMIT 25`),
				p.table(ctx, newTable("Slowest queries on average", columns...), query+mean+` DESC LIMIT 25`),
			)
		}
		return append(out,
			p.table(ctx, newTable("Running now", "PID:number", "Query:code", "Database", "User", "Running for:seconds", "Waiting for"), `
SELECT pid, query, datname, usename, extract(epoch FROM now() - query_start)::float8, coalesce(wait_event_type || ': ' || wait_event, '')
FROM pg_stat_activity WHERE state <> 'idle' AND backend_type = 'client backend' AND pid <> pg_backend_pid() ORDER BY query_start LIMIT 100`),
			p.table(ctx, newTable("Blocked by locks", "PID:number", "Blocked query:code", "Blocked by", "Waiting for:seconds"), `
SELECT pid, query, array_to_string(pg_blocking_pids(pid), ', '), extract(epoch FROM now() - query_start)::float8
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0 LIMIT 100`),
			p.table(ctx, newTable("Tables read in full", "Table", "Full reads:number", "Rows read:number", "Index reads:number", "Live rows:number"), `
SELECT schemaname || '.' || relname, seq_scan, seq_tup_read, coalesce(idx_scan, 0), n_live_tup FROM pg_stat_user_tables
WHERE seq_scan > 0 AND n_live_tup > 10000 ORDER BY seq_tup_read DESC LIMIT 15`)), nil
	case "connections":
		return []Table{
			p.table(ctx, newTable("Sessions", "PID:number", "User", "Database", "Client", "Application", "State", "Connected:time", "In this state:seconds", "Last query:code"), `
SELECT pid, usename, datname, coalesce(host(client_addr), 'local'), application_name, state, backend_start, extract(epoch FROM now() - state_change)::float8, query
FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() ORDER BY backend_start LIMIT 500`),
		}, nil
	case "replication":
		var recovering bool
		if err := p.row(ctx, `SELECT pg_is_in_recovery()`, &recovering); err != nil {
			return nil, err
		}
		out := []Table{}
		if recovering {
			out = append(out, p.table(ctx, newTable("WAL receiver", "State", "Sender", "Slot", "Last message:time"), `
SELECT status, sender_host || ':' || sender_port, coalesce(slot_name, ''), last_msg_receipt_time FROM pg_stat_wal_receiver`))
		} else {
			out = append(out, p.table(ctx, newTable("Standbys", "Name", "Address", "State", "Mode", "Write lag:seconds", "Flush lag:seconds", "Replay lag:seconds", "Behind:bytes"), `
SELECT application_name, host(client_addr), state, sync_state, extract(epoch FROM write_lag)::float8, extract(epoch FROM flush_lag)::float8,
 extract(epoch FROM replay_lag)::float8, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::float8 FROM pg_stat_replication`))
		}
		keep := "pg_current_wal_lsn()"
		if recovering {
			keep = "pg_last_wal_receive_lsn()"
		}
		return append(out,
			p.table(ctx, newTable("Replication slots", "Name", "Type", "Active", "WAL kept:bytes"), `
SELECT slot_name, slot_type, CASE WHEN active THEN 'yes' ELSE 'no' END, pg_wal_lsn_diff(`+keep+`, restart_lsn)::float8 FROM pg_replication_slots`),
			p.table(ctx, newTable("WAL archiver", "Archived:number", "Last archived:time", "Failed:number", "Last failure:time"), `
SELECT archived_count, last_archived_time, failed_count, last_failed_time FROM pg_stat_archiver`)), nil
	case "storage":
		return []Table{
			p.table(ctx, newTable("Databases", "Database", "Size:bytes", "Connections:number", "Temporary files:bytes"), `
SELECT d.datname, CASE WHEN has_database_privilege(d.oid, 'CONNECT') THEN pg_database_size(d.oid) END, s.numbackends, s.temp_bytes
FROM pg_database d LEFT JOIN pg_stat_database s ON s.datid = d.oid WHERE NOT d.datistemplate ORDER BY 2 DESC NULLS LAST`),
			p.table(ctx, newTable("Largest tables of "+p.pool.Config().ConnConfig.Database, "Table", "Total:bytes", "Data:bytes", "Indexes:bytes", "Rows (estimate):number", "Dead rows:number", "Last vacuum:time"), `
SELECT schemaname || '.' || relname, pg_total_relation_size(relid), pg_table_size(relid), pg_indexes_size(relid), n_live_tup, n_dead_tup, greatest(last_vacuum, last_autovacuum)
FROM pg_stat_user_tables ORDER BY 2 DESC LIMIT 50`),
		}, nil
	case "configuration":
		return []Table{p.table(ctx, newTable("Settings changed from their default", "Setting", "Value", "Unit", "Source"), `
SELECT name, setting, coalesce(unit, ''), source FROM pg_settings WHERE source NOT IN ('default', 'client', 'session', 'override') AND name NOT LIKE '%passw%' AND name NOT IN ('primary_conninfo', 'ssl_passphrase_command') ORDER BY name`)}, nil
	case "backups":
		return []Table{p.table(ctx, newTable("WAL archiving", "Archived:number", "Last archived:time", "Failed:number", "Last failure:time"), `
SELECT archived_count, last_archived_time, failed_count, last_failed_time FROM pg_stat_archiver`)}, nil
	default:
		return nil, errors.New("unknown section")
	}
}

func (p *postgres) logs(ctx context.Context, kind string, lines int) (Log, error) {
	if kind != LogServer {
		return Log{}, errLogElsewhere
	}
	var path *string
	if err := p.row(ctx, `SELECT pg_current_logfile()`, &path); err != nil || path == nil || *path == "" {
		return Log{}, errLogElsewhere
	}
	var size int64
	var tail, dir string
	if p.pool.QueryRow(ctx, `SELECT size FROM pg_stat_file($1)`, *path).Scan(&size) != nil {
		_ = p.row(ctx, `SELECT current_setting('data_directory', true)`, &dir)
		if dir == "" {
			return Log{}, errLogElsewhere
		}
		return Log{Source: absolute(dir, *path)}, errLogElsewhere
	}
	span := min(size, int64(lines)*300)
	if p.pool.QueryRow(ctx, `SELECT pg_read_file($1, $2, $3)`, *path, size-span, span).Scan(&tail) != nil {
		return Log{}, errLogElsewhere
	}
	return Log{Source: *path, Lines: parseLines(tail, lines, p.in.Engine)}, nil
}

func (p *postgres) permissions(ctx context.Context) []Check {
	out := []Check{}
	var super, monitor bool
	if err := p.row(ctx, `SELECT rolsuper, pg_has_role(current_user, 'pg_monitor', 'member') FROM pg_roles WHERE rolname = current_user`, &super, &monitor); err != nil {
		return append(out, Check{Name: "Monitoring permissions", State: CheckFailed, Text: err.Error()})
	}
	switch {
	case super:
		out = append(out, Check{Name: "Monitoring permissions", State: CheckWarning, Text: "The account is a superuser. An account with only pg_monitor is enough and safer."})
	case monitor:
		out = append(out, Check{Name: "Monitoring permissions", State: CheckOK, Text: "The account has pg_monitor."})
	default:
		out = append(out, Check{Name: "Monitoring permissions", State: CheckWarning, Text: "Without pg_monitor, sessions, replication and WAL stay partly hidden."})
	}
	p.findStatements(ctx)
	if p.statements == "" {
		out = append(out, Check{Name: "Query statistics", State: CheckWarning, Text: "pg_stat_statements is not installed in this database, so there are no query figures."})
	} else {
		out = append(out, Check{Name: "Query statistics", State: CheckOK, Text: "pg_stat_statements is there."})
	}
	return out
}
