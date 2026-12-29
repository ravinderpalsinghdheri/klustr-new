package audit

import (
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// Timeline events for what users add to a session.
const (
	EventCommentAdded     = "comment-added"
	EventCommentEdited    = "comment-edited"
	EventCommentDeleted   = "comment-deleted"
	EventReferenceAdded   = "reference-added"
	EventReferenceRemoved = "reference-removed"
)

// Comment categories. An empty category is allowed.
var CommentCategories = []string{
	"deployment", "maintenance", "troubleshooting", "configuration", "emergency", "restart", "incident", "monitoring", "other",
}

// Reference types.
var ReferenceTypes = []string{"deployment", "incident", "change", "maintenance", "task"}

const (
	maxCommentLen     = 2000
	maxDescriptionLen = 200
)

// A reference ID is a ticket key such as DEP-1024 or INC-204, never free text.
var refIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}$`)

func migrateV2(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS comments (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL,
	category   TEXT NOT NULL DEFAULT '',
	text       TEXT NOT NULL,
	author     TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	edited_at  INTEGER,
	deleted_at INTEGER,
	deleted_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS comments_session ON comments (session_id, created_at);
CREATE TABLE IF NOT EXISTS comment_revisions (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	comment_id INTEGER NOT NULL,
	at         INTEGER NOT NULL,
	actor      TEXT NOT NULL,
	action     TEXT NOT NULL,
	category   TEXT NOT NULL,
	text       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS revisions_comment ON comment_revisions (comment_id, at);
CREATE TABLE IF NOT EXISTS refs (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id  TEXT NOT NULL,
	type        TEXT NOT NULL,
	ref_id      TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	added_by    TEXT NOT NULL,
	created_at  INTEGER NOT NULL,
	removed_at  INTEGER,
	removed_by  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS refs_session ON refs (session_id);
CREATE INDEX IF NOT EXISTS refs_key ON refs (type, ref_id);
CREATE TABLE IF NOT EXISTS admin_audit (
	id     INTEGER PRIMARY KEY AUTOINCREMENT,
	at     INTEGER NOT NULL,
	actor  TEXT NOT NULL,
	action TEXT NOT NULL,
	detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS admin_audit_at ON admin_audit (at);
CREATE TABLE IF NOT EXISTS settings (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
PRAGMA user_version = 2;`)
	return err
}

// Revision is one version of a comment, kept when it is written, edited or
// deleted, so nothing is overwritten unseen.
type Revision struct {
	At       string `json:"at"`
	Actor    string `json:"actor"`
	Action   string `json:"action"`
	Category string `json:"category"`
	Text     string `json:"text"`
}

// Comment says why a session happened. A deleted comment keeps its place and
// its revisions, without its text.
type Comment struct {
	ID        int64      `json:"id"`
	SessionID string     `json:"sessionId"`
	Category  string     `json:"category"`
	Text      string     `json:"text"`
	Author    string     `json:"author"`
	CreatedAt string     `json:"createdAt"`
	EditedAt  string     `json:"editedAt"`
	DeletedAt string     `json:"deletedAt"`
	DeletedBy string     `json:"deletedBy"`
	Revisions []Revision `json:"revisions"`
	// Mine tells whether the current user wrote it, and so may change it.
	Mine bool `json:"mine"`
}

// Reference ties a session to a deployment, incident, change, maintenance
// ticket or task.
type Reference struct {
	ID          int64  `json:"id"`
	SessionID   string `json:"sessionId"`
	Type        string `json:"type"`
	RefID       string `json:"refId"`
	Description string `json:"description"`
	AddedBy     string `json:"addedBy"`
	CreatedAt   string `json:"createdAt"`
	RemovedAt   string `json:"removedAt"`
	RemovedBy   string `json:"removedBy"`
}

var errNoHistory = errors.New("the connection history is not available")

func cleanComment(category, text string) (string, string, error) {
	text = strings.TrimSpace(strings.ToValidUTF8(text, ""))
	if text == "" {
		return "", "", errors.New("the comment is empty")
	}
	if utf8.RuneCountInString(text) > maxCommentLen {
		return "", "", fmt.Errorf("the comment is longer than %d characters", maxCommentLen)
	}
	if category != "" && !slices.Contains(CommentCategories, category) {
		return "", "", fmt.Errorf("unknown category %q", category)
	}
	return category, text, nil
}

func sessionExists(db *sql.DB, id string) error {
	var one int
	err := db.QueryRow(`SELECT 1 FROM sessions WHERE id = ?`, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("no such session")
	}
	return err
}

func preview(text string) string {
	if utf8.RuneCountInString(text) <= 80 {
		return text
	}
	return string([]rune(text)[:80]) + "…"
}

// AddComment adds a comment by the current user to a session, which may have
// ended long ago.
func (r *Recorder) AddComment(sessionID, category, text string) (Comment, error) {
	if r == nil {
		return Comment{}, errNoHistory
	}
	category, text, err := cleanComment(category, text)
	if err != nil {
		return Comment{}, err
	}
	author, ms := r.user, millis(r.now())
	var id int64
	err = r.do(func(db *sql.DB) error {
		if err := sessionExists(db, sessionID); err != nil {
			return err
		}
		res, err := db.Exec(`INSERT INTO comments (session_id, category, text, author, created_at) VALUES (?, ?, ?, ?, ?)`,
			sessionID, category, text, author, ms)
		if err != nil {
			return err
		}
		if id, err = res.LastInsertId(); err != nil {
			return err
		}
		if _, err := db.Exec(`INSERT INTO comment_revisions (comment_id, at, actor, action, category, text) VALUES (?, ?, ?, 'created', ?, ?)`,
			id, ms, author, category, text); err != nil {
			return err
		}
		return insertEvent(db, sessionID, ms, EventCommentAdded, author, SourceUser, preview(text))
	})
	if err != nil {
		return Comment{}, err
	}
	return Comment{ID: id, SessionID: sessionID, Category: category, Text: text, Author: author, CreatedAt: stamp(ms), Revisions: []Revision{}, Mine: true}, nil
}

// ownComment loads a comment the current user may change: their own, and not
// deleted.
func ownComment(db *sql.DB, id int64, user string) (sessionID string, err error) {
	var author string
	var deleted sql.NullInt64
	err = db.QueryRow(`SELECT session_id, author, deleted_at FROM comments WHERE id = ?`, id).Scan(&sessionID, &author, &deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("no such comment")
	}
	if err != nil {
		return "", err
	}
	if deleted.Valid {
		return "", errors.New("the comment was deleted")
	}
	if author != user {
		return "", fmt.Errorf("only %s, who wrote the comment, can change it", author)
	}
	return sessionID, nil
}

// EditComment changes the current user's own comment. The earlier version
// stays among its revisions.
func (r *Recorder) EditComment(id int64, category, text string) error {
	if r == nil {
		return errNoHistory
	}
	category, text, err := cleanComment(category, text)
	if err != nil {
		return err
	}
	user, ms := r.user, millis(r.now())
	return r.do(func(db *sql.DB) error {
		sessionID, err := ownComment(db, id, user)
		if err != nil {
			return err
		}
		if _, err := db.Exec(`UPDATE comments SET category = ?, text = ?, edited_at = ? WHERE id = ?`, category, text, ms, id); err != nil {
			return err
		}
		if _, err := db.Exec(`INSERT INTO comment_revisions (comment_id, at, actor, action, category, text) VALUES (?, ?, ?, 'edited', ?, ?)`,
			id, ms, user, category, text); err != nil {
			return err
		}
		return insertEvent(db, sessionID, ms, EventCommentEdited, user, SourceUser, preview(text))
	})
}

// DeleteComment hides the current user's own comment. Its revisions, and the
// record that it was deleted, stay.
func (r *Recorder) DeleteComment(id int64) error {
	if r == nil {
		return errNoHistory
	}
	user, ms := r.user, millis(r.now())
	return r.do(func(db *sql.DB) error {
		sessionID, err := ownComment(db, id, user)
		if err != nil {
			return err
		}
		if _, err := db.Exec(`UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?`, ms, user, id); err != nil {
			return err
		}
		if _, err := db.Exec(`INSERT INTO comment_revisions (comment_id, at, actor, action, category, text) VALUES (?, ?, ?, 'deleted', '', '')`,
			id, ms, user); err != nil {
			return err
		}
		return insertEvent(db, sessionID, ms, EventCommentDeleted, user, SourceUser, fmt.Sprintf("Comment %d deleted", id))
	})
}

func cleanReference(typ, refID, description string) (string, string, string, error) {
	if !slices.Contains(ReferenceTypes, typ) {
		return "", "", "", fmt.Errorf("unknown reference type %q", typ)
	}
	refID = strings.TrimSpace(refID)
	if !refIDPattern.MatchString(refID) {
		return "", "", "", errors.New("a reference ID is up to 64 letters, digits and . _ : / # -, such as DEP-1024")
	}
	description = clip(description)
	if utf8.RuneCountInString(description) > maxDescriptionLen {
		return "", "", "", fmt.Errorf("the description is longer than %d characters", maxDescriptionLen)
	}
	return typ, refID, description, nil
}

// AddReference ties a session to a ticket. The same ticket is added only once.
func (r *Recorder) AddReference(sessionID, typ, refID, description string) (Reference, error) {
	if r == nil {
		return Reference{}, errNoHistory
	}
	typ, refID, description, err := cleanReference(typ, refID, description)
	if err != nil {
		return Reference{}, err
	}
	user, ms := r.user, millis(r.now())
	var id int64
	err = r.do(func(db *sql.DB) error {
		if err := sessionExists(db, sessionID); err != nil {
			return err
		}
		var dup int
		if err := db.QueryRow(`SELECT COUNT(*) FROM refs WHERE session_id = ? AND type = ? AND ref_id = ? AND removed_at IS NULL`,
			sessionID, typ, refID).Scan(&dup); err != nil {
			return err
		}
		if dup > 0 {
			return fmt.Errorf("%s is already on this session", refID)
		}
		res, err := db.Exec(`INSERT INTO refs (session_id, type, ref_id, description, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
			sessionID, typ, refID, description, user, ms)
		if err != nil {
			return err
		}
		if id, err = res.LastInsertId(); err != nil {
			return err
		}
		detail := refID
		if description != "" {
			detail += ": " + description
		}
		return insertEvent(db, sessionID, ms, EventReferenceAdded, user, SourceUser, detail)
	})
	if err != nil {
		return Reference{}, err
	}
	return Reference{ID: id, SessionID: sessionID, Type: typ, RefID: refID, Description: description, AddedBy: user, CreatedAt: stamp(ms)}, nil
}

// RemoveReference takes a reference off a session. The record that it was
// there, and who removed it, stays.
func (r *Recorder) RemoveReference(id int64) error {
	if r == nil {
		return errNoHistory
	}
	user, ms := r.user, millis(r.now())
	return r.do(func(db *sql.DB) error {
		var sessionID, refID string
		var removed sql.NullInt64
		err := db.QueryRow(`SELECT session_id, ref_id, removed_at FROM refs WHERE id = ?`, id).Scan(&sessionID, &refID, &removed)
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("no such reference")
		}
		if err != nil {
			return err
		}
		if removed.Valid {
			return nil
		}
		if _, err := db.Exec(`UPDATE refs SET removed_at = ?, removed_by = ? WHERE id = ?`, ms, user, id); err != nil {
			return err
		}
		return insertEvent(db, sessionID, ms, EventReferenceRemoved, user, SourceUser, refID)
	})
}

func (r *Recorder) comments(sessionID string) ([]Comment, error) {
	out := []Comment{}
	rows, err := r.db.Query(`SELECT id, category, text, author, created_at, edited_at, deleted_at, deleted_by FROM comments
		WHERE session_id = ? ORDER BY created_at, id`, sessionID)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		c := Comment{SessionID: sessionID, Revisions: []Revision{}}
		var created int64
		var edited, deleted sql.NullInt64
		if err := rows.Scan(&c.ID, &c.Category, &c.Text, &c.Author, &created, &edited, &deleted, &c.DeletedBy); err != nil {
			_ = rows.Close()
			return out, err
		}
		c.CreatedAt = stamp(created)
		if edited.Valid {
			c.EditedAt = stamp(edited.Int64)
		}
		if deleted.Valid {
			c.DeletedAt, c.Text, c.Category = stamp(deleted.Int64), "", ""
		}
		c.Mine = c.Author == r.user && !deleted.Valid
		out = append(out, c)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	for i := range out {
		revs, err := r.db.Query(`SELECT at, actor, action, category, text FROM comment_revisions WHERE comment_id = ? ORDER BY at, id`, out[i].ID)
		if err != nil {
			return out, err
		}
		for revs.Next() {
			var v Revision
			var at int64
			if err := revs.Scan(&at, &v.Actor, &v.Action, &v.Category, &v.Text); err != nil {
				_ = revs.Close()
				return out, err
			}
			v.At = stamp(at)
			// What a deleted comment said is not shown again.
			if out[i].DeletedAt != "" {
				v.Text, v.Category = "", ""
			}
			out[i].Revisions = append(out[i].Revisions, v)
		}
		_ = revs.Close()
	}
	return out, nil
}

func (r *Recorder) references(sessionID string) ([]Reference, error) {
	out := []Reference{}
	rows, err := r.db.Query(`SELECT id, type, ref_id, description, added_by, created_at, removed_at, removed_by FROM refs
		WHERE session_id = ? ORDER BY created_at, id`, sessionID)
	if err != nil {
		return out, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		ref := Reference{SessionID: sessionID}
		var created int64
		var removed sql.NullInt64
		if err := rows.Scan(&ref.ID, &ref.Type, &ref.RefID, &ref.Description, &ref.AddedBy, &created, &removed, &ref.RemovedBy); err != nil {
			return out, err
		}
		ref.CreatedAt = stamp(created)
		if removed.Valid {
			ref.RemovedAt = stamp(removed.Int64)
		}
		out = append(out, ref)
	}
	return out, rows.Err()
}
