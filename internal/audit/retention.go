package audit

import (
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"time"
)

// Admin audit actions.
const (
	AdminExport          = "export"
	AdminRetentionPolicy = "retention-policy"
	AdminRetentionDelete = "retention-delete"
)

const maxRetentionDays = 3650

// Retention says how long ended sessions are kept. Days 0 keeps them all.
// Nothing is deleted on its own: deleting takes a preview and the user's
// confirmation.
type Retention struct {
	Days           int  `json:"days"`
	KeepBookmarked bool `json:"keepBookmarked"`
}

func (p Retention) validate() error {
	if p.Days < 0 || p.Days > maxRetentionDays {
		return fmt.Errorf("keep between 1 and %d days, or 0 for all", maxRetentionDays)
	}
	return nil
}

func (p Retention) describe() string {
	if p.Days == 0 {
		return "Keep every session"
	}
	s := fmt.Sprintf("Keep %d days", p.Days)
	if p.KeepBookmarked {
		return s + "; bookmarked sessions are kept"
	}
	return s + "; bookmarked sessions are not kept"
}

// RetentionPolicy returns the saved policy. Until one is saved, every
// session is kept and bookmarked ones always are.
func (r *Recorder) RetentionPolicy() (Retention, error) {
	p := Retention{KeepBookmarked: true}
	if r == nil {
		return p, errNoHistory
	}
	rows, err := r.db.Query(`SELECT key, value FROM settings WHERE key IN ('retention_days', 'keep_bookmarked')`)
	if err != nil {
		return p, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return p, err
		}
		switch k {
		case "retention_days":
			p.Days, _ = strconv.Atoi(v)
		case "keep_bookmarked":
			p.KeepBookmarked = v != "0"
		}
	}
	return p, rows.Err()
}

// SetRetentionPolicy saves the policy, and notes who changed it to what.
func (r *Recorder) SetRetentionPolicy(p Retention) error {
	if r == nil {
		return errNoHistory
	}
	if err := p.validate(); err != nil {
		return err
	}
	user, ms := r.user, millis(r.now())
	keep := "1"
	if !p.KeepBookmarked {
		keep = "0"
	}
	return r.do(func(db *sql.DB) error {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		for k, v := range map[string]string{"retention_days": strconv.Itoa(p.Days), "keep_bookmarked": keep} {
			if _, err := tx.Exec(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, k, v); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(`INSERT INTO admin_audit (at, actor, action, detail) VALUES (?, ?, ?, ?)`, ms, user, AdminRetentionPolicy, p.describe()); err != nil {
			return err
		}
		return tx.Commit()
	})
}

// RetentionPreview is what deleting by a policy would remove now.
type RetentionPreview struct {
	// Cutoff is the start time before which ended sessions go; empty when
	// the policy keeps everything.
	Cutoff     string `json:"cutoff"`
	Sessions   int    `json:"sessions"`
	Comments   int    `json:"comments"`
	References int    `json:"references"`
	// KeptBookmarked counts the bookmarked sessions old enough to go that
	// the policy keeps.
	KeptBookmarked int `json:"keptBookmarked"`
	// Oldest is the start of the oldest session that would go.
	Oldest string `json:"oldest"`
}

// expired selects ended sessions older than the policy allows. Open sessions
// are never deleted.
func expiredWhere(p Retention, cutoff int64) (string, []any) {
	where := `started_at < ? AND status NOT IN (?, ?)`
	args := []any{cutoff, StatusConnecting, StatusConnected}
	if p.KeepBookmarked {
		where += ` AND bookmarked = 0`
	}
	return where, args
}

func (r *Recorder) PreviewRetention(p Retention) (RetentionPreview, error) {
	var out RetentionPreview
	if r == nil {
		return out, errNoHistory
	}
	if err := p.validate(); err != nil || p.Days == 0 {
		return out, err
	}
	cutoff := millis(r.now().Add(-time.Duration(p.Days) * 24 * time.Hour))
	out.Cutoff = stamp(cutoff)
	where, args := expiredWhere(p, cutoff)
	var oldest sql.NullInt64
	err := r.db.QueryRow(`SELECT COUNT(*), MIN(started_at),
		(SELECT COUNT(*) FROM comments WHERE session_id IN (SELECT id FROM sessions WHERE `+where+`)),
		(SELECT COUNT(*) FROM refs WHERE session_id IN (SELECT id FROM sessions WHERE `+where+`))
		FROM sessions WHERE `+where, append(append(append([]any{}, args...), args...), args...)...).
		Scan(&out.Sessions, &oldest, &out.Comments, &out.References)
	if err != nil {
		return out, err
	}
	if oldest.Valid {
		out.Oldest = stamp(oldest.Int64)
	}
	if p.KeepBookmarked {
		err = r.db.QueryRow(`SELECT COUNT(*) FROM sessions WHERE started_at < ? AND status NOT IN (?, ?) AND bookmarked = 1`,
			cutoff, StatusConnecting, StatusConnected).Scan(&out.KeptBookmarked)
	}
	return out, err
}

// ApplyRetention deletes what PreviewRetention showed. expected is the number
// of sessions the user confirmed; when the history changed since, nothing is
// deleted and the user is asked to look again.
func (r *Recorder) ApplyRetention(p Retention, expected int) (int, error) {
	if r == nil {
		return 0, errNoHistory
	}
	if err := p.validate(); err != nil {
		return 0, err
	}
	if p.Days == 0 {
		return 0, errors.New("the policy keeps every session")
	}
	user, now := r.user, r.now()
	cutoff := millis(now.Add(-time.Duration(p.Days) * 24 * time.Hour))
	deleted := 0
	err := r.do(func(db *sql.DB) error {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		where, args := expiredWhere(p, cutoff)
		if err := tx.QueryRow(`SELECT COUNT(*) FROM sessions WHERE `+where, args...).Scan(&deleted); err != nil {
			return err
		}
		if deleted != expected {
			return fmt.Errorf("%d sessions match now, not the %d you confirmed; preview again", deleted, expected)
		}
		ids := `SELECT id FROM sessions WHERE ` + where
		for _, stmt := range []string{
			`DELETE FROM comment_revisions WHERE comment_id IN (SELECT id FROM comments WHERE session_id IN (` + ids + `))`,
			`DELETE FROM comments WHERE session_id IN (` + ids + `)`,
			`DELETE FROM refs WHERE session_id IN (` + ids + `)`,
			`DELETE FROM events WHERE session_id IN (` + ids + `)`,
			`DELETE FROM sessions WHERE ` + where,
		} {
			if _, err := tx.Exec(stmt, args...); err != nil {
				return err
			}
		}
		detail := fmt.Sprintf("Deleted %d sessions started before %s (%s)", deleted, stamp(cutoff), p.describe())
		if _, err := tx.Exec(`INSERT INTO admin_audit (at, actor, action, detail) VALUES (?, ?, ?, ?)`, millis(now), user, AdminRetentionDelete, detail); err != nil {
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return 0, err
	}
	return deleted, nil
}

// AdminEvent is a change to the history itself: an export, a policy change or
// a deletion.
type AdminEvent struct {
	ID     int64  `json:"id"`
	At     string `json:"at"`
	Actor  string `json:"actor"`
	Action string `json:"action"`
	Detail string `json:"detail"`
}

// AdminTrail lists the latest changes to the history, newest first.
func (r *Recorder) AdminTrail(limit int) ([]AdminEvent, error) {
	out := []AdminEvent{}
	if r == nil {
		return out, errNoHistory
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := r.db.Query(`SELECT id, at, actor, action, detail FROM admin_audit ORDER BY at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return out, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var e AdminEvent
		var at int64
		if err := rows.Scan(&e.ID, &at, &e.Actor, &e.Action, &e.Detail); err != nil {
			return out, err
		}
		e.At = stamp(at)
		out = append(out, e)
	}
	return out, rows.Err()
}

func (r *Recorder) noteAdmin(action, detail string) error {
	user, ms := r.user, millis(r.now())
	return r.do(func(db *sql.DB) error {
		_, err := db.Exec(`INSERT INTO admin_audit (at, actor, action, detail) VALUES (?, ?, ?, ?)`, ms, user, action, clip(detail))
		return err
	})
}
