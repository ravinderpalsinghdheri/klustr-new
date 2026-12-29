package audit

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Export formats.
const (
	FormatCSV  = "csv"
	FormatJSON = "json"
)

// maxExport bounds one export; narrow the filters for more.
const maxExport = 100_000

// ExportedSession is a session with everything recorded about it.
type ExportedSession struct {
	Row
	Events         []Event     `json:"events"`
	CommentEntries []Comment   `json:"commentEntries"`
	ReferenceItems []Reference `json:"referenceItems"`
}

type exportFile struct {
	ExportedAt string            `json:"exportedAt"`
	ExportedBy string            `json:"exportedBy"`
	Filter     Filter            `json:"filter"`
	Note       string            `json:"note"`
	Sessions   []ExportedSession `json:"sessions"`
}

const exportNote = "Recorded by Nemesis. Times are UTC. Terminal input and output are not recorded; no password, key or token is in this file."

// Export writes every session the filter matches, in all pages, as CSV or
// JSON. It returns the file and the number of sessions in it. Saving it is
// the caller's, and so is calling RecordExport once it is saved.
func (r *Recorder) Export(f Filter, format string) ([]byte, int, error) {
	if r == nil {
		return nil, 0, errNoHistory
	}
	if format != FormatCSV && format != FormatJSON {
		return nil, 0, fmt.Errorf("unknown format %q", format)
	}
	f.Page, f.PageSize = 1, maxPageSize
	var sessions []ExportedSession
	for {
		page, err := r.List(f)
		if err != nil {
			return nil, 0, err
		}
		if page.Total > maxExport {
			return nil, 0, fmt.Errorf("%d sessions match; narrow the filters to at most %d", page.Total, maxExport)
		}
		for _, row := range page.Rows {
			d, err := r.Get(row.ID)
			if err != nil {
				return nil, 0, err
			}
			sessions = append(sessions, ExportedSession{Row: row, Events: d.Events, CommentEntries: d.Comments, ReferenceItems: d.References})
		}
		if len(page.Rows) < f.PageSize {
			break
		}
		f.Page++
	}
	if sessions == nil {
		sessions = []ExportedSession{}
	}
	f.Page, f.PageSize = 0, 0
	if format == FormatJSON {
		data, err := json.MarshalIndent(exportFile{
			ExportedAt: stamp(millis(r.now())), ExportedBy: r.user, Filter: f, Note: exportNote, Sessions: sessions,
		}, "", "  ")
		return data, len(sessions), err
	}
	data, err := exportCSV(sessions)
	return data, len(sessions), err
}

var csvHeader = []string{
	"Session ID", "Started (UTC)", "Signed in (UTC)", "Ended (UTC)", "Duration (s)", "Status", "End reason", "Type", "Started by",
	"Nemesis user", "Remote user", "Server", "Environment", "Remote address", "SSH port", "Source IP", "Reconnects", "Bookmarked",
	"References", "Comments", "Timeline",
}

func exportCSV(sessions []ExportedSession) ([]byte, error) {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.Write(csvHeader); err != nil {
		return nil, err
	}
	for _, s := range sessions {
		duration := ""
		if s.Seconds >= 0 {
			duration = strconv.FormatInt(s.Seconds, 10)
		}
		var refs, comments, timeline []string
		for _, ref := range s.ReferenceItems {
			if ref.RemovedAt != "" {
				continue
			}
			text := ref.Type + " " + ref.RefID
			if ref.Description != "" {
				text += ": " + ref.Description
			}
			refs = append(refs, text)
		}
		for _, c := range s.CommentEntries {
			if c.DeletedAt != "" {
				comments = append(comments, fmt.Sprintf("[%s] %s: (deleted by %s)", c.CreatedAt, c.Author, c.DeletedBy))
				continue
			}
			comments = append(comments, fmt.Sprintf("[%s] %s: %s", c.CreatedAt, c.Author, c.Text))
		}
		for _, e := range s.Events {
			timeline = append(timeline, fmt.Sprintf("%s %s %s", e.At, e.Type, e.Detail))
		}
		record := []string{
			s.ID, s.StartedAt, s.ConnectedAt, s.EndedAt, duration, s.Status, s.EndReason, s.Type, s.InitiatedBy,
			s.User, s.RemoteUser, s.ServerName, s.Environment, s.Host, strconv.Itoa(s.Port), s.SourceIP, strconv.Itoa(s.Reconnects),
			strconv.FormatBool(s.Bookmarked), strings.Join(refs, " | "), strings.Join(comments, " | "), strings.Join(timeline, " | "),
		}
		for i := range record {
			record[i] = safeCell(record[i])
		}
		if err := w.Write(record); err != nil {
			return nil, err
		}
	}
	w.Flush()
	return buf.Bytes(), w.Error()
}

// safeCell keeps a spreadsheet from running a cell as a formula: comments and
// end reasons are free text.
func safeCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

// RecordExport notes in the admin trail that an export was saved.
func (r *Recorder) RecordExport(format string, count int, f Filter, file string) error {
	if r == nil {
		return errNoHistory
	}
	if file == "" {
		return errors.New("no file")
	}
	return r.noteAdmin(AdminExport, fmt.Sprintf("Exported %d sessions as %s to %s (%s)", count, strings.ToUpper(format), file, describeFilter(f)))
}

func describeFilter(f Filter) string {
	var parts []string
	add := func(name, v string) {
		if v != "" {
			parts = append(parts, name+"="+v)
		}
	}
	add("from", f.From)
	add("to", f.To)
	add("server", f.ServerID)
	if len(f.ServerIDs) > 0 {
		add("servers", strings.Join(f.ServerIDs, ","))
	}
	add("environment", f.Environment)
	add("status", f.Status)
	add("type", f.Type)
	add("user", f.User)
	add("remoteUser", f.RemoteUser)
	add("sourceIp", f.SourceIP)
	add("refType", f.RefType)
	add("refId", f.RefID)
	add("search", f.Search)
	if f.Bookmarked {
		parts = append(parts, "bookmarked")
	}
	if f.HasComments {
		parts = append(parts, "with comments")
	}
	if len(parts) == 0 {
		return "no filters"
	}
	return strings.Join(parts, ", ")
}
