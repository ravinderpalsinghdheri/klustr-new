package databases

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	LogServer = "server"
	LogSlow   = "slow"

	SeverityError   = "error"
	SeverityWarning = "warning"
	SeverityInfo    = "info"

	maxLogLines = 2000
)

type LogLine struct {
	// Time is as the log has it, in RFC 3339 where that is certain.
	Time     string `json:"time"`
	Severity string `json:"severity"`
	Text     string `json:"text"`
}

type Log struct {
	Source string    `json:"source"`
	Lines  []LogLine `json:"lines"`
	// Note says why there is nothing.
	Note string `json:"note"`
}

// errLogElsewhere is returned with the path of a log file the database does
// not show itself. Source is "" when even that is not known.
var errLogElsewhere = errors.New("the database does not show this log")

var (
	errorWords   = regexp.MustCompile(`(?i)\b(error|fatal|panic|critical|emergency|alert|exception)\b|<Error>|<Fatal>|<Critical>|^\d+:\w \d.*# `)
	warningWords = regexp.MustCompile(`(?i)\b(warn|warning)\b|<Warning>`)
	leadingTime  = regexp.MustCompile(`^\[?(\d{4}[-.]\d\d[-.]\d\d[T ]\d\d?:\d\d:\d\d(?:[.,]\d+)?(?: ?(?:Z|UTC|GMT|[+-]\d\d:?\d\d))?)\]?\s*`)
	redisTime    = regexp.MustCompile(`^\d+:\w (\d\d \w{3} \d{4} \d\d:\d\d:\d\d\.\d+) `)
	secretish    = regexp.MustCompile(`(?i)(password|passwd|identified by|requirepass|masterauth|secret)(\s*[=:]?\s*)('[^']*'|"[^"]*"|\S+)`)
)

// maskSecrets hides whatever follows a word for a password. It rather hides too
// much, but for the common "password authentication failed".
func maskSecrets(text string) string {
	return secretish.ReplaceAllStringFunc(text, func(match string) string {
		parts := secretish.FindStringSubmatch(match)
		if parts[3] == "authentication" {
			return match
		}
		return parts[1] + parts[2] + "?"
	})
}

func severityOf(text string) string {
	switch {
	case errorWords.MatchString(text):
		return SeverityError
	case warningWords.MatchString(text):
		return SeverityWarning
	default:
		return SeverityInfo
	}
}

// parseJSON reads the log of a CloudNativePG Pod, which holds that of PostgreSQL.
func parseJSON(line string) (LogLine, bool) {
	var e struct {
		TS     string `json:"ts"`
		Level  string `json:"level"`
		Msg    string `json:"msg"`
		Error  string `json:"error"`
		Record struct {
			Severity string `json:"error_severity"`
			Message  string `json:"message"`
			Detail   string `json:"detail"`
		} `json:"record"`
	}
	if !strings.HasPrefix(line, "{") || json.Unmarshal([]byte(line), &e) != nil || e.Msg == "" {
		return LogLine{}, false
	}
	l := LogLine{Time: e.TS, Severity: severityOf(e.Level), Text: strings.TrimSpace(e.Msg + " " + e.Error)}
	if e.Record.Message != "" {
		l.Severity = severityOf(e.Record.Severity)
		l.Text = strings.TrimSpace(e.Record.Severity + ": " + e.Record.Message + " " + e.Record.Detail)
	}
	l.Text = clip(maskSecrets(l.Text))
	return l, true
}

func parseLine(line, engine string) LogLine {
	if engine == MongoDB {
		return parseMongoLine(line)
	}
	if l, ok := parseJSON(line); ok {
		return l
	}
	l := LogLine{Severity: severityOf(line)}
	if engine == Redis {
		// 1:M 27 Dec 2026 01:02:03.456 * Ready; # is a warning.
		if m := redisTime.FindStringSubmatchIndex(line); m != nil {
			l.Time = line[m[2]:m[3]]
			l.Severity = SeverityInfo
			if strings.HasPrefix(line[m[1]:], "#") {
				l.Severity = SeverityWarning
			}
		}
	} else if m := leadingTime.FindStringSubmatchIndex(line); m != nil {
		l.Time = strings.Replace(line[m[2]:m[3]], " UTC", "Z", 1)
		l.Time = strings.Replace(strings.Replace(l.Time, " GMT", "Z", 1), " ", "T", 1)
		line = line[m[1]:]
	}
	// Statements in a log can hold values, and passwords above all.
	l.Text = clip(maskSecrets(line))
	return l
}

func parseLines(text string, most int, engine string) []LogLine {
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if len(lines) > most {
		lines = lines[len(lines)-most:]
	}
	out := []LogLine{}
	for _, line := range lines {
		if line = strings.TrimRight(line, "\r"); line != "" {
			out = append(out, parseLine(line, engine))
		}
	}
	return out
}

// Logs returns the latest lines of a log: from the database itself, from
// Kubernetes, or from the file on its server.
func (m *Manager) Logs(ctx context.Context, id, kind string, lines int) (Log, error) {
	w, err := m.monitor(id)
	if err != nil {
		return Log{}, err
	}
	lines = max(10, min(lines, maxLogLines))
	ctx, cancel := context.WithTimeout(ctx, w.in.atLeast(sectionTimeout))
	defer cancel()
	path := w.in.LogPath
	if kind != LogServer || path == "" {
		w.mu.Lock()
		secret := w.secret
		w.mu.Unlock()
		eng, err := newEngine(w.in, secret, m.dialer(w.in))
		if err != nil {
			return Log{}, err
		}
		defer eng.close()
		log, err := eng.logs(ctx, kind, lines)
		if !errors.Is(err, errLogElsewhere) {
			// The log of a database that is down is worth the most.
			if err == nil || w.in.Route != RouteKubernetes || kind != LogServer {
				return log, err
			}
		}
		path = log.Source
		if kind != LogServer && path == "" {
			return Log{Lines: []LogLine{}, Note: "This engine keeps no log of its own for slow queries. See Query Monitoring."}, nil
		}
	}
	if w.in.Route == RouteKubernetes && m.outside.PodLogs != nil && kind == LogServer {
		text, err := m.outside.PodLogs(ctx, w.in.KubeContext, w.in.KubeNamespace, w.in.KubeService, lines)
		return Log{Source: "Pods of " + w.in.KubeService, Lines: parseLines(text, lines, w.in.Engine)}, err
	}
	if path == "" {
		return Log{Lines: []LogLine{}, Note: "The database does not tell where its log is. Enter the log file in its settings."}, nil
	}
	if w.in.HostSource != HostServer && w.in.HostSource != HostLocal {
		return Log{Source: path, Lines: []LogLine{}, Note: "The log is a file on the database server. Choose that server as the source of the machine's figures to read it."}, nil
	}
	text, err := m.command(ctx, w.in, "tail -n "+strconv.Itoa(lines)+" -- "+shellQuote(path))
	if err != nil {
		return Log{Source: path, Lines: []LogLine{}, Note: err.Error()}, nil
	}
	return Log{Source: path, Lines: parseLines(strings.ToValidUTF8(text, "\uFFFD"), lines, w.in.Engine)}, nil
}

const (
	BackupOK      = "ok"
	BackupFailed  = "failed"
	BackupUnknown = "unknown"
)

type BackupFile struct {
	Name     string  `json:"name"`
	Bytes    float64 `json:"bytes"`
	At       string  `json:"at"`
	Kind     string  `json:"kind"`
	Seconds  float64 `json:"seconds"`
	Problem  string  `json:"problem"`
	finished time.Time
}

// Backup is what is known of the backups of a database. That a job ended well
// does not prove that its backup can be restored, and nothing here says so.
type Backup struct {
	State       string       `json:"state"`
	Source      string       `json:"source"`
	Destination string       `json:"destination"`
	Problem     string       `json:"problem"`
	Retention   string       `json:"retention"`
	CheckedAt   string       `json:"checkedAt"`
	Files       []BackupFile `json:"files"`
}

func (m *Manager) checkBackup(ctx context.Context, in Instance, st *Status, before Backup) Backup {
	now := time.Now()
	b := Backup{State: BackupUnknown, CheckedAt: stamp(now), Files: []BackupFile{}}
	switch in.BackupSource {
	case BackupFolder:
		b.Source, b.Destination = "Folder", in.BackupPath
		out, err := m.command(ctx, in, `[ -d `+shellQuote(in.BackupPath)+` ] || { echo "the folder is not there" >&2; exit 1; }
find -L `+shellQuote(in.BackupPath)+` -maxdepth 3 -type f -printf '%T@ %s %P\n' | sort -rn | head -n 50`)
		if err != nil {
			b.Problem = err.Error()
			return b
		}
		b.Files = parseBackupFiles(out)
	case BackupPgBackRest:
		b.Source = "pgBackRest"
		out, err := m.command(ctx, in, "pgbackrest info --output=json")
		if err != nil {
			b.Problem = err.Error()
			return b
		}
		if b.Files, b.Destination, err = parsePgBackRest(out, in.BackupPath); err != nil {
			b.Problem = err.Error()
			return b
		}
	default:
		if st.State != StateOnline && before.State != "" {
			return before
		}
		b.State, b.Problem = "", ""
		return b
	}
	return judgeBackup(b, in, now)
}

func judgeBackup(b Backup, in Instance, now time.Time) Backup {
	limit := time.Duration(in.BackupMaxAgeHours) * time.Hour
	switch {
	case len(b.Files) == 0:
		b.State, b.Problem = BackupFailed, "There is no backup."
	case b.Files[0].Problem != "":
		b.State, b.Problem = BackupFailed, b.Files[0].Problem
	case now.Sub(b.Files[0].finished) > limit:
		b.State, b.Problem = BackupFailed, "The last backup is older than "+strconv.Itoa(in.BackupMaxAgeHours)+" hours."
	default:
		b.State = BackupOK
	}
	return b
}

func parseBackupFiles(out string) []BackupFile {
	files := []BackupFile{}
	for line := range strings.Lines(out) {
		f := strings.SplitN(strings.TrimRight(line, "\r\n"), " ", 3)
		if len(f) != 3 {
			continue
		}
		at := time.Unix(int64(atof(f[0])), 0)
		file := BackupFile{Name: f[2], Bytes: atof(f[1]), At: stamp(at), Kind: "File", finished: at}
		if file.Bytes == 0 {
			file.Problem = "The file is empty."
		}
		files = append(files, file)
	}
	return files
}

func parsePgBackRest(out, stanza string) (files []BackupFile, destination string, err error) {
	var stanzas []struct {
		Name   string `json:"name"`
		Status struct {
			Message string `json:"message"`
		} `json:"status"`
		Repo []struct {
			Cipher string `json:"cipher"`
		} `json:"repo"`
		Backup []struct {
			Label     string `json:"label"`
			Type      string `json:"type"`
			Error     bool   `json:"error"`
			Timestamp struct {
				Start int64 `json:"start"`
				Stop  int64 `json:"stop"`
			} `json:"timestamp"`
			Info struct {
				Size       float64 `json:"size"`
				Repository struct {
					Delta float64 `json:"delta"`
				} `json:"repository"`
			} `json:"info"`
		} `json:"backup"`
	}
	files = []BackupFile{}
	if err := json.Unmarshal([]byte(out), &stanzas); err != nil {
		return files, "", errors.New("pgbackrest gave no readable answer")
	}
	for _, s := range stanzas {
		if stanza != "" && s.Name != strings.TrimPrefix(stanza, "/") {
			continue
		}
		destination = "Stanza " + s.Name
		for _, b := range s.Backup {
			at := time.Unix(b.Timestamp.Stop, 0)
			f := BackupFile{Name: b.Label, Kind: b.Type, Bytes: b.Info.Size, At: stamp(at), Seconds: float64(b.Timestamp.Stop - b.Timestamp.Start), finished: at}
			if b.Error {
				f.Problem = "pgBackRest found damaged pages in this backup."
			}
			// Newest first.
			files = append([]BackupFile{f}, files...)
		}
		return files, destination, nil
	}
	return files, "", errors.New("pgbackrest knows no such stanza")
}

func operatorBackup(op OperatorCluster, in Instance, now time.Time) Backup {
	b := Backup{Source: "CloudNativePG", Destination: "Cluster " + op.Name, CheckedAt: stamp(now), Files: []BackupFile{}}
	if op.FirstRecovery != "" {
		b.Retention = "Can be restored from " + op.FirstRecovery + " on"
	}
	if at, err := time.Parse(time.RFC3339, op.LastBackup); err == nil {
		b.Files = append(b.Files, BackupFile{Name: op.Name, Kind: "Base backup", At: stamp(at), finished: at})
	}
	b = judgeBackup(b, in, now)
	if failed, err := time.Parse(time.RFC3339, op.LastFailedBackup); err == nil && (len(b.Files) == 0 || failed.After(b.Files[0].finished)) {
		b.State, b.Problem = BackupFailed, "The last backup failed at "+stamp(failed)+"."
	}
	return b
}
