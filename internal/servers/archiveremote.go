package servers

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"io"
	"path"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// maxCommand stays below the 128 KiB Linux allows one argument.
const maxCommand = 120 << 10

var errTooManyNames = errors.New("too many items are selected; select the folder they are in instead")

//go:embed archive.py
var archivePython string

// archiveScript runs one program on the server and reports its progress. Its
// stdin stays open for as long as the work is wanted: when it ends, because
// the user cancelled or the connection broke, the program is stopped and what
// it wrote is deleted.
func archiveScript(kind string, r TransferRequest, part string) string {
	quoted := make([]string, len(r.Names))
	for i, name := range r.Names {
		quoted[i] = shellQuote(name)
	}
	names := strings.Join(quoted, " ")
	format := archiveFormat(r.Archive)
	if kind == TransferExtract {
		format = archiveFormat(r.Names[0])
	}
	program, gz := "tar", ""
	if format == formatZip {
		program = "python3"
	}
	if format == formatTarGz {
		gz = "z"
	}
	python := `python3 -c "$(echo ` + base64.StdEncoding.EncodeToString([]byte(archivePython)) + ` | base64 -d)" `
	var before, work, at string
	switch {
	case kind == TransferCompress:
		before = `find ` + pathNames(r.Names) + ` -type f -exec stat -c %s {} + 2>/dev/null | awk '{s+=$1;n++} END{printf "klustr:total %.0f %d\n",s,n}'`
		if format == formatZip {
			work = python + `pack "$part" ` + names
		} else {
			work = `tar -c` + gz + `f - -- ` + names + ` >"$part"`
			at = `sed -n 's/^rchar: //p' /proc/$pid/io`
		}
	case format == formatZip:
		before = `echo "klustr:total $(stat -c %s -- ` + names + `) 0"`
		work = python + `unpack ` + pathNames(r.Names) + ` "$part"`
	default:
		// The offset is shared with whatever program reads the file.
		before = `echo "klustr:total $(stat -c %s -- ` + names + `) 0"
mkdir -- "$part" || exit 2
exec 4<` + pathNames(r.Names) + ` || exit 2`
		work = `tar -x` + gz + `of - -C "$part" <&4`
		at = `sed -n 's/^pos:[^0-9]*//p' /proc/$$/fdinfo/4`
	}
	if at == "" {
		at = "true"
	}
	return `export LC_ALL=C; unset TAR_OPTIONS GZIP
command -v ` + program + ` >/dev/null 2>&1 || { echo klustr:missing ` + program + `; exit 0; }
trap '' PIPE HUP TERM
part=` + shellQuote(path.Join(r.ToDir, part)) + `
cd -- ` + shellQuote(r.FromDir) + ` || exit 2
exec 3<&0
` + before + `
( trap - PIPE HUP TERM; exec 3<&-; exec ` + work + ` ) &
pid=$!
( trap - TERM; read -r _ <&3; kill $pid ) >/dev/null 2>&1 &
guard=$!
while kill -0 $pid 2>/dev/null; do
  n=$(` + at + ` 2>/dev/null); [ -n "$n" ] && echo "klustr:at $n"
  sleep 0.4 2>/dev/null || sleep 1
done
wait $pid; code=$?
kill $guard 2>/dev/null
if [ $code != 0 ] && ! { [ $code = 1 ] && [ -f "$part" ]; }; then
  [ -d "$part" ] && chmod -R u+rwX -- "$part" 2>/dev/null
  rm -rf -- "$part"
elif [ -d "$part" ]; then
  find "$part" -type f '(' -perm -4000 -o -perm -2000 ')' -exec chmod u-s,g-s {} +
fi
exit $code
`
}

// pathNames writes names so that no program takes one for an option.
func pathNames(names []string) string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = shellQuote("./" + name)
	}
	return strings.Join(out, " ")
}

// archiveThere lets the server do the work. missing says why it cannot.
func (m *Manager) archiveThere(ctx context.Context, t *transfer, kind string, r TransferRequest, part string) (missing string, err error) {
	client, _, err := m.liveClient(r.FromID)
	if err != nil {
		return "", err
	}
	platform, err := detectPlatform(ctx, client)
	if err != nil || platform == platformWindows {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "the server does not run commands", nil
	}
	command := posixCommand(archiveScript(kind, r, part))
	if len(command) > maxCommand {
		return "", errTooManyNames
	}
	lines := &lineWriter{line: func(line string) {
		word, rest, _ := strings.Cut(line, " ")
		fields := strings.Fields(rest)
		switch word {
		case "klustr:missing":
			missing = "the server has no " + rest
		case "klustr:skip":
			t.remark(rest + ": left out, it is a pipe, socket or device")
		case "klustr:total":
			if len(fields) == 2 {
				size, _ := strconv.ParseInt(fields[0], 10, 64)
				files, _ := strconv.Atoi(fields[1])
				t.update(func(i *Transfer) { i.Counting, i.TotalBytes, i.TotalItems = false, size, files })
			}
		case "klustr:at":
			if at, err := strconv.ParseInt(strings.TrimSpace(rest), 10, 64); err == nil {
				// It also counts the program's own files.
				t.update(func(i *Transfer) { i.DoneBytes = max(i.DoneBytes, min(at, i.TotalBytes)) })
			}
		}
	}}
	exit, stderr, err := runWhileWanted(ctx, client, command, lines)
	if err != nil {
		if ctx.Err() == nil {
			err = errConnectionLost
		}
		return "", err
	}
	if missing != "" || exit == 0 {
		return missing, nil
	}
	said, onlyRemarks := toolSaid(stderr)
	if exit == 1 && onlyRemarks && kind == TransferCompress {
		// GNU tar: the archive is fine, but a file was written to meanwhile.
		for _, line := range said {
			t.remark(line)
		}
		return "", nil
	}
	if len(said) == 0 {
		return "", errors.New("the server stopped the work without saying why")
	}
	return "", errors.New(strings.Join(said[:min(3, len(said))], "; "))
}

// toolSaid cleans what tar or python printed. remarks is false when any of it
// is more than a file that changed.
func toolSaid(stderr string) (lines []string, remarks bool) {
	remarks = true
	for line := range strings.Lines(strings.ToValidUTF8(stderr, "\uFFFD")) {
		line = strings.TrimPrefix(strings.TrimSpace(line), "tar: ")
		if line == "" || strings.HasPrefix(line, "Exiting with failure") || strings.HasPrefix(line, "error exit delayed") || strings.HasPrefix(line, "Child returned") {
			continue
		}
		lines = append(lines, line)
		if !strings.Contains(line, "file changed as we read it") && !strings.HasSuffix(line, "socket ignored") {
			remarks = false
		}
	}
	return lines, remarks && len(lines) > 0
}

// lineWriter hands over whole lines.
type lineWriter struct {
	line func(string)
	rest []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.rest = append(w.rest, p...)
	for {
		i := bytes.IndexByte(w.rest, '\n')
		if i < 0 {
			break
		}
		w.line(strings.ToValidUTF8(string(w.rest[:i]), "\uFFFD"))
		w.rest = w.rest[i+1:]
	}
	if len(w.rest) > 64<<10 {
		w.rest = nil
	}
	return len(p), nil
}

// runWhileWanted runs a command that watches its stdin, and closes that when
// ctx ends.
func runWhileWanted(ctx context.Context, client *ssh.Client, command string, stdout io.Writer) (int, string, error) {
	session, err := newSession(ctx, client)
	if err != nil {
		return 0, "", err
	}
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return 0, "", err
	}
	var stderr cappedBuffer
	session.Stdout, session.Stderr = stdout, &stderr
	if err := session.Start(command); err != nil {
		return 0, "", err
	}
	done := make(chan error, 1)
	go func() { done <- session.Wait() }()
	select {
	case err = <-done:
	case <-ctx.Done():
		_ = stdin.Close()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		return 0, "", ctx.Err()
	}
	var exit *ssh.ExitError
	if errors.As(err, &exit) {
		return exit.ExitStatus(), stderr.String(), nil
	}
	return 0, stderr.String(), err
}
