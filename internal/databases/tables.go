package databases

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Column kinds tell the frontend how to format and align a cell.
const (
	kindText    = "text"
	kindCode    = "code"
	kindNumber  = "number"
	kindBytes   = "bytes"
	kindMillis  = "ms"
	kindSeconds = "seconds"
	kindPercent = "percent"
	kindTime    = "time"
)

type Column struct {
	Label string `json:"label"`
	Kind  string `json:"kind"`
}

// Table is one block of a detail tab. Note says why it is empty or partial.
type Table struct {
	Title   string   `json:"title"`
	Columns []Column `json:"columns"`
	Rows    [][]any  `json:"rows"`
	Note    string   `json:"note"`
}

// newTable takes columns as "Label:kind".
func newTable(title string, columns ...string) Table {
	t := Table{Title: title, Columns: []Column{}, Rows: [][]any{}}
	for _, c := range columns {
		label, kind, ok := strings.Cut(c, ":")
		if !ok {
			kind = kindText
		}
		t.Columns = append(t.Columns, Column{Label: label, Kind: kind})
	}
	return t
}

func (t *Table) add(cells ...any) { t.Rows = append(t.Rows, cells) }

func unavailable(title, why string) Table {
	t := newTable(title)
	t.Note = why
	return t
}

const maxQueryText = 4000

var (
	quoted   = regexp.MustCompile(`(?s)'(?:[^'\\]|\\.|'')*'?`)
	dollar   = regexp.MustCompile(`(?s)\$([A-Za-z_]*)\$.*`)
	numbers  = regexp.MustCompile(`\b\d+(?:\.\d+)?\b`)
	blobs    = regexp.MustCompile(`(?i)\b0x[0-9a-f]+\b`)
	dblQuote = regexp.MustCompile(`(?s)"(?:[^"\\]|\\.)*"?`)
	spaces   = regexp.MustCompile(`\s+`)
)

// redact takes the values out of a statement, so that what it was asked for
// shows and whom it was about does not. In MySQL a double-quoted word is a
// value too.
func redact(sql string, doubleQuotes bool) string {
	sql = quoted.ReplaceAllString(sql, "?")
	if doubleQuotes {
		sql = dblQuote.ReplaceAllString(sql, "?")
	}
	sql = dollar.ReplaceAllString(sql, "?")
	sql = blobs.ReplaceAllString(sql, "?")
	sql = numbers.ReplaceAllString(sql, "?")
	return clip(strings.TrimSpace(spaces.ReplaceAllString(sql, " ")))
}

func clip(s string) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	if len(s) <= maxQueryText {
		return s
	}
	cut := maxQueryText
	for !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "…"
}
