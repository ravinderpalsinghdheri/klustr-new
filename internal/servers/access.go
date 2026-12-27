package servers

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

const (
	// accessTimeout bounds a change that goes through a whole tree.
	accessTimeout = 10 * time.Minute
	countTimeout  = 20 * time.Second
	maxAccounts   = 5000
)

// OwnedItem says whom a file belongs to, as names where they are known.
type OwnedItem struct {
	Name  string `json:"name"`
	Owner string `json:"owner"`
	Group string `json:"group"`
}

// FileAccess is what the permissions dialog needs to know about a place.
type FileAccess struct {
	Items  []OwnedItem `json:"items"`
	Users  []string    `json:"users"`
	Groups []string    `json:"groups"`
	// User makes the changes. Root needs no more rights than it has.
	User string `json:"user"`
	Root bool   `json:"root"`
	// CanElevate is set where administrator rights can be asked for.
	CanElevate bool `json:"canElevate"`
	// Problem says why owners cannot be read or changed here.
	Problem string `json:"problem"`
}

const (
	ScopeFiles   = "files"
	ScopeFolders = "folders"
)

// AccessChange leaves alone what is empty. Mode is an octal number.
type AccessChange struct {
	Mode      string `json:"mode"`
	Owner     string `json:"owner"`
	Group     string `json:"group"`
	Recursive bool   `json:"recursive"`
	// Scope limits a recursive change to ScopeFiles or ScopeFolders.
	Scope string `json:"scope"`
	// Admin runs it as root: through sudo on a server, and with the system's
	// own password dialog on this computer.
	Admin bool `json:"admin"`
}

type TreeCount struct {
	Files   int `json:"files"`
	Folders int `json:"folders"`
	Links   int `json:"links"`
	// Complete is false when not everything could be looked at.
	Complete bool `json:"complete"`
}

var errNoCommands = errors.New("this server does not run commands, so only simple permissions can be changed here")

// shellAt runs a script where the files are.
func (m *Manager) shellAt(ctx context.Context, id, script string, admin bool) (result, error) {
	if id == "" {
		return localShell(ctx, script, admin)
	}
	client, _, err := m.liveClient(id)
	if err != nil {
		return result{}, err
	}
	platform, err := detectPlatform(ctx, client)
	if err != nil || platform == platformWindows {
		return result{}, errNoCommands
	}
	command, stdin := posixCommand(script), ""
	if admin {
		password := m.sudoPassword(id)
		command = posixCommand(elevatedScript(script, password != ""))
		if password != "" {
			stdin = password + "\n"
		}
	}
	if len(command) > maxCommand {
		return result{}, errTooManyNames
	}
	var out, errOut cappedBuffer
	exit, err := runOn(ctx, client, command, stdin, &out, &errOut)
	if errors.Is(err, context.DeadlineExceeded) {
		err = errTooSlow
	}
	return result{stdout: out.String(), stderr: errOut.String(), exit: exit}, err
}

func localShell(ctx context.Context, script string, admin bool) (result, error) {
	if runtime.GOOS == "windows" {
		return result{}, errors.New("Windows has no owners and permissions of this kind")
	}
	if len(script) > maxCommand {
		return result{}, errTooManyNames
	}
	args := []string{"sh", "-c", script}
	if admin {
		args = append([]string{"pkexec"}, args...)
	}
	var out, errOut cappedBuffer
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Stdout, cmd.Stderr = &out, &errOut
	err := cmd.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) && ctx.Err() == nil {
		if admin && (exit.ExitCode() == 126 || exit.ExitCode() == 127) {
			return result{}, errors.New("the administrator sign-in was cancelled or refused; nothing was changed")
		}
		err = nil
	}
	if ctx.Err() != nil {
		err = errTooSlow
	}
	return result{stdout: out.String(), stderr: errOut.String(), exit: cmd.ProcessState.ExitCode()}, err
}

// sudoPassword is the sign-in password. The secret of a key is its passphrase,
// which sudo has no use for.
func (m *Manager) sudoPassword(id string) string {
	if l := m.link(id); l != nil {
		l.mu.Lock()
		defer l.mu.Unlock()
		if l.server.Auth == AuthPassword {
			return l.secret
		}
		return ""
	}
	if s, err := m.server(id); err == nil && s.Auth == AuthPassword {
		return m.secret(id)
	}
	return ""
}

// ReadAccess looks up owners, and who else there is on that computer.
func (m *Manager) ReadAccess(ctx context.Context, id, dir string, names []string) (FileAccess, error) {
	access := FileAccess{Items: []OwnedItem{}, Users: []string{}, Groups: []string{}}
	if err := m.checkPlace(id, dir, names); err != nil {
		return access, err
	}
	elevate := "sudo"
	if id == "" {
		elevate = "pkexec"
	}
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	res, err := m.shellAt(ctx, id, `export LC_ALL=C
echo "klustr:me $(id -u) $(id -un)"
command -v `+elevate+` >/dev/null 2>&1 && echo klustr:elevate
echo klustr:users; getent passwd 2>/dev/null || cat /etc/passwd
echo klustr:groups; getent group 2>/dev/null || cat /etc/group
echo klustr:items; cd -- `+shellQuote(dir)+` || exit 1
for f in `+pathNames(names)+`; do
  stat -c '%u:%g:%U:%G' "$f" 2>/dev/null || stat -f '%u:%g:%Su:%Sg' "$f" 2>/dev/null || echo :::
done
`, false)
	if err != nil {
		if isLost(err) {
			return access, errConnectionLost
		}
		access.Problem = err.Error()
		return access, nil
	}
	part := ""
	var users, groups [][]string
	for line := range strings.Lines(strings.ToValidUTF8(res.stdout, "\uFFFD")) {
		line = strings.TrimRight(line, "\n")
		if rest, ok := strings.CutPrefix(line, "klustr:"); ok {
			word, rest, _ := strings.Cut(rest, " ")
			switch word {
			case "me":
				uid, name, _ := strings.Cut(rest, " ")
				access.User, access.Root = name, uid == "0"
			case "elevate":
				access.CanElevate = true
			default:
				part = word
			}
			continue
		}
		fields := strings.Split(line, ":")
		switch {
		case part == "users" && len(fields) >= 4:
			users = append(users, fields)
		case part == "groups" && len(fields) >= 3:
			groups = append(groups, fields)
		case part == "items" && len(fields) == 4 && len(access.Items) < len(names):
			owner, group := fields[2], fields[3]
			if owner == "UNKNOWN" {
				owner = fields[0]
			}
			if group == "UNKNOWN" {
				group = fields[1]
			}
			access.Items = append(access.Items, OwnedItem{names[len(access.Items)], owner, group})
		}
	}
	access.Users, access.Groups = accountNames(users), accountNames(groups)
	access.CanElevate = access.CanElevate && !access.Root
	return access, nil
}

// accountNames puts root and people first and what services use after them.
func accountNames(lines [][]string) []string {
	rank := func(f []string) int {
		id, err := strconv.Atoi(f[2])
		if err == nil && (id == 0 || id >= 1000 && id < 65000) {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(lines, func(a, b []string) int {
		if by := rank(a) - rank(b); by != 0 {
			return by
		}
		return strings.Compare(a[0], b[0])
	})
	names := []string{}
	for _, f := range lines {
		if validAccount(f[0]) == nil && !slices.Contains(names, f[0]) && len(names) < maxAccounts {
			names = append(names, f[0])
		}
	}
	return names
}

var accountPattern = regexp.MustCompile(`^[\pL\pN_][\pL\pN_.@\\+-]*\$?$`)

func validAccount(name string) error {
	if len(name) > 256 || !accountPattern.MatchString(name) {
		return fmt.Errorf("%q is not a valid user or group name", name)
	}
	return nil
}

func (m *Manager) checkPlace(id, dir string, names []string) error {
	if len(names) == 0 {
		return errors.New("nothing is selected")
	}
	for _, name := range names {
		if err := checkName(name); err != nil {
			return err
		}
	}
	if o, err := m.other(id); err != nil {
		return err
	} else if _, isFTP := o.(*ftpLink); isFTP {
		return errors.New("FTP does not say who owns a file")
	}
	if id == "" && !filepath.IsAbs(filepath.FromSlash(dir)) || id != "" && !path.IsAbs(dir) {
		return errors.New("this is not a full path")
	}
	return nil
}

func parseMode(text string) (uint32, error) {
	perm, err := strconv.ParseUint(text, 8, 32)
	if err != nil || perm > 0o7777 || len(text) < 3 || len(text) > 4 {
		return 0, fmt.Errorf("%q is not a valid permission number, such as 755", text)
	}
	return uint32(perm), nil
}

// ChangeAccess changes permissions, owner and group of names. It goes into
// folders only when asked to, and never through links.
func (m *Manager) ChangeAccess(ctx context.Context, id, dir string, names []string, c AccessChange) error {
	if err := m.assertWritable(); err != nil {
		return err
	}
	if err := m.checkPlace(id, dir, names); err != nil {
		return err
	}
	for _, name := range []string{c.Owner, c.Group} {
		if name == "" {
			continue
		}
		if err := validAccount(name); err != nil {
			return err
		}
	}
	perm := uint32(0)
	if c.Mode != "" {
		var err error
		if perm, err = parseMode(c.Mode); err != nil {
			return err
		}
	}
	if c.Owner == "" && c.Group == "" && c.Mode == "" {
		return errors.New("there is nothing to change")
	}
	if c.Scope != "" && c.Scope != ScopeFiles && c.Scope != ScopeFolders {
		return fmt.Errorf("unknown scope %q", c.Scope)
	}
	if c.Recursive {
		if err := m.checkTree(ctx, id, dir, names); err != nil {
			return err
		}
	} else if id != "" && !c.Admin && c.Owner == "" && c.Group == "" {
		// Works on servers that run no commands too.
		return m.SetFileMode(ctx, id, dir, names, perm)
	}
	ctx, cancel := context.WithTimeout(ctx, accessTimeout)
	defer cancel()
	res, err := m.shellAt(ctx, id, accessScript(dir, names, c, perm), c.Admin)
	if err != nil {
		return err
	}
	return accessProblem(res, c.Admin)
}

// checkTree refuses to go through folders a system cannot do without.
func (m *Manager) checkTree(ctx context.Context, id, dir string, names []string) error {
	if id == "" {
		for _, name := range names {
			if err := protects(localFiles{}, dir, name); err != nil {
				return err
			}
		}
		return nil
	}
	_, err := withFiles(ctx, m, id, func(c *sftp.Client) (struct{}, error) {
		for _, name := range names {
			if err := checkRemovable(c, dir, name); err != nil {
				return struct{}{}, err
			}
		}
		return struct{}{}, nil
	})
	return err
}

func accessScript(dir string, names []string, c AccessChange, perm uint32) string {
	var s strings.Builder
	s.WriteString("export LC_ALL=C\nfail=0\n")
	numeric := func(name string) bool { _, err := strconv.ParseUint(name, 10, 32); return err == nil }
	// Before anything is changed.
	if c.Owner != "" && !numeric(c.Owner) {
		fmt.Fprintf(&s, "id -u %s >/dev/null 2>&1 || { echo klustr:no-user >&2; exit 1; }\n", shellQuote(c.Owner))
	}
	if c.Group != "" && !numeric(c.Group) {
		q := shellQuote(c.Group)
		fmt.Fprintf(&s, "getent group %s >/dev/null 2>&1 || cut -d: -f1 /etc/group | grep -qxF -- %s || { echo klustr:no-group >&2; exit 1; }\n", q, q)
	}
	fmt.Fprintf(&s, "cd -- %s || exit 1\nfor f in %s; do\n", shellQuote(dir), pathNames(names))
	s.WriteString(`if [ ! -e "$f" ] && [ ! -L "$f" ]; then echo "$f: No such file or directory" >&2; fail=1; continue; fi` + "\n")
	// Both come before chmod, as they take setuid away again.
	for _, do := range []struct{ tool, to string }{{"chown", c.Owner}, {"chgrp", c.Group}} {
		if do.to == "" {
			continue
		}
		to := shellQuote(do.to)
		switch {
		case !c.Recursive:
			fmt.Fprintf(&s, "%s -h %s \"$f\" || fail=1\n", do.tool, to)
		case c.Scope == "":
			fmt.Fprintf(&s, "%s -RhP %s \"$f\" || fail=1\n", do.tool, to)
		case c.Scope == ScopeFiles:
			fmt.Fprintf(&s, "find \"$f\" ! -type d -exec %s -h %s {} + || fail=1\n", do.tool, to)
		default:
			fmt.Fprintf(&s, "find \"$f\" -type d -exec %s -h %s {} + || fail=1\n", do.tool, to)
		}
	}
	if c.Mode != "" {
		// Five digits also clear setgid on a folder, which GNU chmod keeps otherwise.
		mode := fmt.Sprintf("%05o", perm)
		files := `find "$f" -type f -exec chmod ` + mode + " {} + || fail=1\n"
		folders := `find "$f" -depth -type d -exec chmod ` + mode + " {} + || fail=1\n"
		switch {
		case !c.Recursive:
			s.WriteString(`[ -L "$f" ] || chmod ` + mode + " \"$f\" || fail=1\n")
		case c.Scope == ScopeFiles:
			s.WriteString(files)
		default:
			// On the way down where that opens folders closed until now, else at
			// the end, when nothing needs to get into them any more.
			if perm&0o700 == 0o700 {
				s.WriteString(`find "$f" -type d -exec chmod ` + mode + " {} \\; || fail=1\n")
				folders = ""
			}
			if c.Scope == "" {
				s.WriteString(files)
			}
			s.WriteString(folders)
		}
	}
	s.WriteString("done\nexit $fail\n")
	return s.String()
}

func accessProblem(res result, admin bool) error {
	if res.exit == 0 {
		return nil
	}
	stderr := strings.ToValidUTF8(res.stderr, "\uFFFD")
	switch {
	case strings.Contains(stderr, needsSudoMark):
		return errNeedsSudo
	case strings.Contains(stderr, "klustr:no-user"):
		return errors.New("there is no user with this name on that computer; nothing was changed")
	case strings.Contains(stderr, "klustr:no-group"):
		return errors.New("there is no group with this name on that computer; nothing was changed")
	}
	var lines []string
	for line := range strings.Lines(stderr) {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return res.problem()
	}
	text := strings.Join(lines[:min(3, len(lines))], "\n")
	if more := len(lines) - 3; more > 0 {
		text += fmt.Sprintf("\nand %d more", more)
	}
	if !admin && (strings.Contains(stderr, "ermitted") || strings.Contains(stderr, "ermission denied")) {
		text += "\nThis user may not do that. Only an administrator can change the owner, or choose a group the user is not in."
	}
	return errors.New(text)
}

// CountTree counts what a recursive change of names would reach.
func (m *Manager) CountTree(ctx context.Context, id, dir string, names []string) (TreeCount, error) {
	if err := m.checkPlace(id, dir, names); err != nil {
		return TreeCount{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, countTimeout)
	defer cancel()
	place, err := m.openEraser(ctx, id, dir)
	if err != nil {
		return TreeCount{}, fileProblem(err)
	}
	defer place.Close()
	defer context.AfterFunc(ctx, func() { _ = place.Close() })()
	found := TreeCount{Complete: true}
	var walk func(rel string, info fs.FileInfo)
	walk = func(rel string, info fs.FileInfo) {
		switch {
		case ctx.Err() != nil:
			found.Complete = false
			return
		case info.Mode()&fs.ModeSymlink != 0:
			found.Links++
			return
		case !info.IsDir():
			found.Files++
			return
		}
		found.Folders++
		children, err := place.ReadDir(rel)
		if err != nil {
			found.Complete = false
		}
		for _, child := range children {
			if checkName(child.Name()) == nil {
				walk(path.Join(rel, child.Name()), child)
			}
		}
	}
	for _, name := range names {
		if info, err := place.Lstat(name); err != nil {
			found.Complete = false
		} else {
			walk(name, info)
		}
	}
	return found, nil
}
