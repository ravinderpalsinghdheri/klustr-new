package audit

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

const schemaVersion = 2

func migrate(db *sql.DB) error {
	var version int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	if version > schemaVersion {
		return fmt.Errorf("the connection history was written by a newer Nemesis (version %d)", version)
	}
	if version < 1 {
		if err := migrateV1(db); err != nil {
			return err
		}
	}
	if version < 2 {
		if err := migrateV2(db); err != nil {
			return err
		}
	}
	return nil
}

func migrateV1(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS sessions (
	id           TEXT PRIMARY KEY,
	server_id    TEXT NOT NULL,
	server_name  TEXT NOT NULL,
	environment  TEXT NOT NULL,
	host         TEXT NOT NULL,
	port         INTEGER NOT NULL,
	remote_user  TEXT NOT NULL,
	os_user      TEXT NOT NULL,
	source_ip    TEXT NOT NULL DEFAULT '',
	type         TEXT NOT NULL,
	initiated_by TEXT NOT NULL,
	started_at   INTEGER NOT NULL,
	connected_at INTEGER,
	ended_at     INTEGER,
	status       TEXT NOT NULL,
	end_reason   TEXT NOT NULL DEFAULT '',
	reconnects   INTEGER NOT NULL DEFAULT 0,
	bookmarked   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_started ON sessions (started_at);
CREATE INDEX IF NOT EXISTS sessions_server ON sessions (server_id, started_at);
CREATE INDEX IF NOT EXISTS sessions_status ON sessions (status, started_at);
CREATE TABLE IF NOT EXISTS events (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL,
	at         INTEGER NOT NULL,
	type       TEXT NOT NULL,
	actor      TEXT NOT NULL DEFAULT '',
	source     TEXT NOT NULL,
	detail     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS events_session ON events (session_id, at, id);
PRAGMA user_version = 1;`)
	return err
}

// interruptLeftovers marks what an earlier run left open. Its end time is not
// known, so none is written.
func (r *Recorder) interruptLeftovers() error {
	rows, err := r.db.Query(`SELECT id FROM sessions WHERE status IN (?, ?)`, StatusConnecting, StatusConnected)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	const reason = "Nemesis stopped before this session ended; its end time was not recorded"
	ms := millis(r.now())
	for _, id := range ids {
		if _, err := r.db.Exec(`UPDATE sessions SET status = ?, end_reason = ? WHERE id = ?`, StatusInterrupted, reason, id); err != nil {
			return err
		}
		if err := insertEvent(r.db, id, ms, EventInterrupted, "", SourceNemesis, "Found open when Nemesis started again: "+reason); err != nil {
			return err
		}
	}
	return nil
}

// Filter narrows the history. Empty fields match everything.
type Filter struct {
	// From and To are RFC 3339 times; To is exclusive.
	From        string   `json:"from"`
	To          string   `json:"to"`
	ServerID    string   `json:"serverId"`
	ServerIDs   []string `json:"serverIds"`
	Environment string   `json:"environment"`
	Status      string   `json:"status"`
	Type        string   `json:"type"`
	RemoteUser  string   `json:"remoteUser"`
	User        string   `json:"user"`
	SourceIP    string   `json:"sourceIp"`
	Search      string   `json:"search"`
	Bookmarked  bool     `json:"bookmarked"`
	// HasComments keeps sessions with at least one comment that stands.
	HasComments bool `json:"hasComments"`
	// RefType and RefID keep sessions with such a reference; RefID matches
	// part of the ID, in any case.
	RefType  string `json:"refType"`
	RefID    string `json:"refId"`
	Oldest   bool   `json:"oldest"`
	Page     int    `json:"page"`
	PageSize int    `json:"pageSize"`
}

// Row is one session in the list.
type Row struct {
	ID          string `json:"id"`
	ServerID    string `json:"serverId"`
	ServerName  string `json:"serverName"`
	Environment string `json:"environment"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	RemoteUser  string `json:"remoteUser"`
	User        string `json:"user"`
	SourceIP    string `json:"sourceIp"`
	Type        string `json:"type"`
	InitiatedBy string `json:"initiatedBy"`
	StartedAt   string `json:"startedAt"`
	ConnectedAt string `json:"connectedAt"`
	EndedAt     string `json:"endedAt"`
	Status      string `json:"status"`
	EndReason   string `json:"endReason"`
	// Seconds is how long the session was signed in, up to now while it is
	// open; -1 when that is not known.
	Seconds    int64 `json:"seconds"`
	Reconnects int   `json:"reconnects"`
	Bookmarked bool  `json:"bookmarked"`
	// Comments counts the comments that stand; References are the IDs of the
	// references that do, oldest first.
	Comments   int      `json:"comments"`
	References []string `json:"references"`
}

// Page is one page of the list, and how many sessions match in all.
type Page struct {
	Rows     []Row `json:"rows"`
	Total    int   `json:"total"`
	Page     int   `json:"page"`
	PageSize int   `json:"pageSize"`
}

// Event is one entry of a session's timeline.
type Event struct {
	ID     int64  `json:"id"`
	At     string `json:"at"`
	Type   string `json:"type"`
	Actor  string `json:"actor"`
	Source string `json:"source"`
	Detail string `json:"detail"`
}

// Detail is a session with its whole timeline.
type Detail struct {
	Session    Row         `json:"session"`
	Events     []Event     `json:"events"`
	Comments   []Comment   `json:"comments"`
	References []Reference `json:"references"`
}

const (
	defaultPageSize = 50
	maxPageSize     = 500
)

const rowColumns = `id, server_id, server_name, environment, host, port, remote_user, os_user, source_ip, type, initiated_by,
	started_at, connected_at, ended_at, status, end_reason, reconnects, bookmarked,
	(SELECT COUNT(*) FROM comments c WHERE c.session_id = sessions.id AND c.deleted_at IS NULL),
	(SELECT group_concat(ref_id, char(31)) FROM (SELECT ref_id FROM refs x WHERE x.session_id = sessions.id AND x.removed_at IS NULL ORDER BY x.created_at, x.id))`

func (f Filter) where() (string, []any, error) {
	var clauses []string
	var args []any
	add := func(clause string, values ...any) {
		clauses = append(clauses, clause)
		args = append(args, values...)
	}
	for _, bound := range []struct {
		value, op string
	}{{f.From, ">="}, {f.To, "<"}} {
		if bound.value == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339, bound.value)
		if err != nil {
			return "", nil, fmt.Errorf("not a date: %q", bound.value)
		}
		add("started_at "+bound.op+" ?", millis(t))
	}
	if f.ServerID != "" {
		add("server_id = ?", f.ServerID)
	}
	if len(f.ServerIDs) > 0 {
		marks := strings.TrimSuffix(strings.Repeat("?,", len(f.ServerIDs)), ",")
		values := make([]any, len(f.ServerIDs))
		for i, id := range f.ServerIDs {
			values[i] = id
		}
		add("server_id IN ("+marks+")", values...)
	}
	for _, eq := range []struct{ column, value string }{
		{"environment", f.Environment}, {"type", f.Type}, {"remote_user", f.RemoteUser}, {"os_user", f.User}, {"source_ip", f.SourceIP},
	} {
		if eq.value != "" {
			add(eq.column+" = ?", eq.value)
		}
	}
	if f.Status != "" {
		add("status = ?", f.Status)
	}
	if f.Bookmarked {
		add("bookmarked = 1")
	}
	if f.HasComments {
		add("EXISTS (SELECT 1 FROM comments c WHERE c.session_id = sessions.id AND c.deleted_at IS NULL)")
	}
	if f.RefType != "" || strings.TrimSpace(f.RefID) != "" {
		like := "%" + escapeLike(strings.ToLower(strings.TrimSpace(f.RefID))) + "%"
		add(`EXISTS (SELECT 1 FROM refs x WHERE x.session_id = sessions.id AND x.removed_at IS NULL
			AND (? = '' OR x.type = ?) AND lower(x.ref_id) LIKE ? ESCAPE '\')`, f.RefType, f.RefType, like)
	}
	if q := strings.TrimSpace(f.Search); q != "" {
		like := "%" + escapeLike(strings.ToLower(q)) + "%"
		add(`(lower(server_name) LIKE ? ESCAPE '\' OR lower(host) LIKE ? ESCAPE '\' OR lower(remote_user) LIKE ? ESCAPE '\'
			OR lower(os_user) LIKE ? ESCAPE '\' OR source_ip LIKE ? ESCAPE '\' OR id LIKE ? ESCAPE '\' OR lower(end_reason) LIKE ? ESCAPE '\'
			OR EXISTS (SELECT 1 FROM refs x WHERE x.session_id = sessions.id AND x.removed_at IS NULL AND lower(x.ref_id) LIKE ? ESCAPE '\'))`,
			like, like, like, like, like, like, like, like)
	}
	if len(clauses) == 0 {
		return "", nil, nil
	}
	return " WHERE " + strings.Join(clauses, " AND "), args, nil
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// List returns one page of sessions, newest first unless Oldest is set.
func (r *Recorder) List(f Filter) (Page, error) {
	if r == nil {
		return Page{Rows: []Row{}}, errors.New("the connection history is not available")
	}
	size := f.PageSize
	if size <= 0 {
		size = defaultPageSize
	}
	size = min(size, maxPageSize)
	page := max(f.Page, 1)
	where, args, err := f.where()
	if err != nil {
		return Page{Rows: []Row{}}, err
	}
	out := Page{Rows: []Row{}, Page: page, PageSize: size}
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM sessions`+where, args...).Scan(&out.Total); err != nil {
		return out, err
	}
	order := "DESC"
	if f.Oldest {
		order = "ASC"
	}
	rows, err := r.db.Query(`SELECT `+rowColumns+` FROM sessions`+where+
		` ORDER BY started_at `+order+`, id `+order+` LIMIT ? OFFSET ?`, append(args, size, (page-1)*size)...)
	if err != nil {
		return out, err
	}
	defer func() { _ = rows.Close() }()
	now := r.now()
	for rows.Next() {
		row, err := scanRow(rows, now)
		if err != nil {
			return out, err
		}
		out.Rows = append(out.Rows, row)
	}
	return out, rows.Err()
}

type scanner interface{ Scan(dest ...any) error }

func scanRow(s scanner, now time.Time) (Row, error) {
	var row Row
	var started int64
	var connected, ended sql.NullInt64
	var bookmarked int
	var refs sql.NullString
	err := s.Scan(&row.ID, &row.ServerID, &row.ServerName, &row.Environment, &row.Host, &row.Port, &row.RemoteUser, &row.User,
		&row.SourceIP, &row.Type, &row.InitiatedBy, &started, &connected, &ended, &row.Status, &row.EndReason, &row.Reconnects, &bookmarked,
		&row.Comments, &refs)
	if err != nil {
		return row, err
	}
	row.References = []string{}
	if refs.Valid && refs.String != "" {
		row.References = strings.Split(refs.String, "\x1f")
	}
	row.Bookmarked = bookmarked == 1
	row.StartedAt = stamp(started)
	row.Seconds = -1
	if connected.Valid {
		row.ConnectedAt = stamp(connected.Int64)
	}
	if ended.Valid {
		row.EndedAt = stamp(ended.Int64)
	}
	switch {
	case connected.Valid && ended.Valid:
		row.Seconds = max(0, (ended.Int64-connected.Int64)/1000)
	case connected.Valid && row.Status == StatusConnected:
		row.Seconds = max(0, (millis(now)-connected.Int64)/1000)
	case !connected.Valid && row.Status == StatusFailed:
		row.Seconds = 0
	}
	return row, nil
}

func stamp(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z") }

// Get returns a session and its timeline, oldest event first.
func (r *Recorder) Get(id string) (Detail, error) {
	if r == nil {
		return Detail{Events: []Event{}, Comments: []Comment{}, References: []Reference{}}, errors.New("the connection history is not available")
	}
	row, err := scanRow(r.db.QueryRow(`SELECT `+rowColumns+` FROM sessions WHERE id = ?`, id), r.now())
	if errors.Is(err, sql.ErrNoRows) {
		return Detail{Events: []Event{}, Comments: []Comment{}, References: []Reference{}}, errors.New("no such session")
	}
	if err != nil {
		return Detail{Events: []Event{}, Comments: []Comment{}, References: []Reference{}}, err
	}
	out := Detail{Session: row, Events: []Event{}, Comments: []Comment{}, References: []Reference{}}
	rows, err := r.db.Query(`SELECT id, at, type, actor, source, detail FROM events WHERE session_id = ? ORDER BY at, id`, id)
	if err != nil {
		return out, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var e Event
		var at int64
		if err := rows.Scan(&e.ID, &at, &e.Type, &e.Actor, &e.Source, &e.Detail); err != nil {
			return out, err
		}
		e.At = stamp(at)
		out.Events = append(out.Events, e)
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	if out.Comments, err = r.comments(id); err != nil {
		return out, err
	}
	out.References, err = r.references(id)
	return out, err
}

// SetBookmark marks or unmarks a session, and notes who did in its timeline.
func (r *Recorder) SetBookmark(id string, on bool) error {
	if r == nil {
		return errors.New("the connection history is not available")
	}
	osUser := r.user
	ms := millis(r.now())
	return r.do(func(db *sql.DB) error {
		var current int
		if err := db.QueryRow(`SELECT bookmarked FROM sessions WHERE id = ?`, id).Scan(&current); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return errors.New("no such session")
			}
			return err
		}
		want := 0
		typ, text := EventBookmarkRemoved, "Bookmark removed"
		if on {
			want, typ, text = 1, EventBookmarkAdded, "Bookmarked"
		}
		if current == want {
			return nil
		}
		if _, err := db.Exec(`UPDATE sessions SET bookmarked = ? WHERE id = ?`, want, id); err != nil {
			return err
		}
		return insertEvent(db, id, ms, typ, osUser, SourceUser, text)
	})
}

// Summary is a server's history at a glance.
type Summary struct {
	Total          int    `json:"total"`
	Successful     int    `json:"successful"`
	Failed         int    `json:"failed"`
	Bookmarked     int    `json:"bookmarked"`
	LastUser       string `json:"lastUser"`
	LastRemoteUser string `json:"lastRemoteUser"`
	LastConnected  string `json:"lastConnected"`
	// WithComments counts sessions with a comment that stands; References
	// are the latest distinct reference IDs on the server's sessions.
	WithComments int      `json:"withComments"`
	References   []string `json:"references"`
}

// ServerSummary counts a server's sessions. Successful ones are those that
// signed in.
func (r *Recorder) ServerSummary(serverID string) (Summary, error) {
	s := Summary{References: []string{}}
	if r == nil {
		return s, errors.New("the connection history is not available")
	}
	err := r.db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(connected_at IS NOT NULL), 0), COALESCE(SUM(status = ?), 0), COALESCE(SUM(bookmarked), 0)
		FROM sessions WHERE server_id = ?`, StatusFailed, serverID).Scan(&s.Total, &s.Successful, &s.Failed, &s.Bookmarked)
	if err != nil {
		return s, err
	}
	err = r.db.QueryRow(`SELECT COUNT(*) FROM sessions WHERE server_id = ?
		AND EXISTS (SELECT 1 FROM comments c WHERE c.session_id = sessions.id AND c.deleted_at IS NULL)`, serverID).Scan(&s.WithComments)
	if err != nil {
		return s, err
	}
	rows, err := r.db.Query(`SELECT x.ref_id FROM refs x JOIN sessions ON sessions.id = x.session_id
		WHERE sessions.server_id = ? AND x.removed_at IS NULL GROUP BY x.ref_id ORDER BY MAX(x.created_at) DESC LIMIT 5`, serverID)
	if err != nil {
		return s, err
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return s, err
		}
		s.References = append(s.References, id)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return s, err
	}
	var at sql.NullInt64
	err = r.db.QueryRow(`SELECT os_user, remote_user, connected_at FROM sessions WHERE server_id = ? AND connected_at IS NOT NULL
		ORDER BY connected_at DESC LIMIT 1`, serverID).Scan(&s.LastUser, &s.LastRemoteUser, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if at.Valid {
		s.LastConnected = stamp(at.Int64)
	}
	return s, err
}

// Facets are the values the filters can offer.
type Facets struct {
	Users       []string `json:"users"`
	RemoteUsers []string `json:"remoteUsers"`
	SourceIPs   []string `json:"sourceIps"`
}

func (r *Recorder) Facets() (Facets, error) {
	out := Facets{Users: []string{}, RemoteUsers: []string{}, SourceIPs: []string{}}
	if r == nil {
		return out, errors.New("the connection history is not available")
	}
	for _, f := range []struct {
		column string
		into   *[]string
	}{{"os_user", &out.Users}, {"remote_user", &out.RemoteUsers}, {"source_ip", &out.SourceIPs}} {
		rows, err := r.db.Query(`SELECT DISTINCT ` + f.column + ` FROM sessions WHERE ` + f.column + ` <> '' ORDER BY 1 LIMIT 200`)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				_ = rows.Close()
				return out, err
			}
			*f.into = append(*f.into, v)
		}
		_ = rows.Close()
	}
	return out, nil
}
