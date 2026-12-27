// Package apps finds the applications installed on this computer and opens
// files with them. It never runs a file itself, only a program the user chose,
// with the file as its argument.
package apps

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

// App is an installed application that takes files.
type App struct {
	// ID stays the same between starts. An application the user picked by its
	// program has the path as ID.
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
	// Icon is a data URI, "" when none was found.
	Icon string `json:"icon"`
	// Text is set on editors and viewers for any kind of text.
	Text bool `json:"text"`
	// Extensions are those the application says it opens, without the dot.
	Extensions []string `json:"extensions"`

	// line is the whole command for a file; nil is the program and the file.
	line func(file string) []string
}

// List is what is installed, by name.
type List struct {
	Apps []App `json:"apps"`
	// Defaults are the system's own choices: an application ID by extension.
	Defaults map[string]string `json:"defaults"`
}

type Finder struct {
	mu    sync.Mutex
	list  List
	found bool
}

func New() *Finder { return &Finder{} }

// List looks for applications the first time and when refresh is set.
func (f *Finder) List(refresh bool) List {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.found || refresh {
		f.list, f.found = discover(), true
	}
	return f.list
}

// Pick describes a program the user chose.
func (f *Finder) Pick(program string) (App, error) {
	program = filepath.Clean(program)
	if err := checkProgram(program); err != nil {
		return App{}, err
	}
	for _, app := range f.List(false).Apps {
		if sameProgram(app.Path, program) {
			return app, nil
		}
	}
	base := filepath.Base(program)
	return App{ID: program, Name: strings.TrimSuffix(base, filepath.Ext(base)), Path: program, Extensions: []string{}}, nil
}

// Open starts the application with this ID on a file of this computer.
func (f *Finder) Open(ctx context.Context, id, file string) error {
	file = filepath.FromSlash(file)
	if !filepath.IsAbs(file) {
		return errors.New("this is not a full path")
	}
	if info, err := os.Stat(file); err != nil {
		return err
	} else if !info.Mode().IsRegular() {
		return errors.New("this is not a regular file")
	}
	program, args, err := f.command(id, file)
	if err != nil {
		return err
	}
	return start(ctx, program, args)
}

func (f *Finder) command(id, file string) (string, []string, error) {
	list := f.List(false).Apps
	if i := slices.IndexFunc(list, func(a App) bool { return a.ID == id }); i >= 0 {
		app := list[i]
		if err := checkProgram(app.Path); err != nil {
			return "", nil, fmt.Errorf("%s is no longer installed", app.Name)
		}
		if app.line == nil {
			return app.Path, []string{file}, nil
		}
		line := app.line(file)
		return line[0], line[1:], nil
	}
	if !filepath.IsAbs(id) {
		return "", nil, errors.New("this application is no longer installed")
	}
	if err := checkProgram(id); err != nil {
		return "", nil, err
	}
	if runtime.GOOS == "darwin" && strings.HasSuffix(id, ".app") {
		return "/usr/bin/open", []string{"-a", id, file}, nil
	}
	return id, []string{file}, nil
}

// runners would execute a file instead of showing it.
var runners = []string{
	"sh", "bash", "dash", "zsh", "fish", "ksh", "csh", "tcsh", "busybox", "env", "sudo", "pkexec", "xargs", "nohup", "setsid",
	"perl", "ruby", "node", "deno", "bun", "php", "lua", "java", "javaw", "wine", "wine64", "mono", "dotnet",
	"cmd", "powershell", "pwsh", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "msiexec", "regedit", "explorer",
}

func isRunner(program string) bool {
	name := strings.ToLower(filepath.Base(program))
	name = strings.TrimSuffix(name, ".exe")
	return slices.Contains(runners, name) || strings.HasPrefix(name, "python") || strings.HasPrefix(name, "wine-") || strings.HasPrefix(name, "ld-linux")
}

func checkProgram(program string) error {
	info, err := os.Stat(program)
	if errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("%s is not there any more", program)
	}
	if err != nil {
		return err
	}
	if runtime.GOOS == "darwin" && info.IsDir() && strings.HasSuffix(program, ".app") {
		return nil
	}
	if !info.Mode().IsRegular() || !isExecutable(program, info) {
		return fmt.Errorf("%s is not a program", program)
	}
	// A link to a shell is a shell.
	real, err := filepath.EvalSymlinks(program)
	if err != nil {
		return err
	}
	if isRunner(program) || isRunner(real) {
		return fmt.Errorf("%s would run the file instead of opening it", filepath.Base(program))
	}
	return nil
}

func isExecutable(program string, info fs.FileInfo) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Ext(program), ".exe")
	}
	return info.Mode().Perm()&0o111 != 0
}

// sameProgram compares names too: every snap is a link to the same program.
func sameProgram(a, b string) bool {
	if a == b {
		return true
	}
	if filepath.Base(a) != filepath.Base(b) {
		return false
	}
	x, errX := os.Stat(a)
	y, errY := os.Stat(b)
	return errX == nil && errY == nil && os.SameFile(x, y)
}

// startupTime is how long a program is watched for a failure right after it
// was started.
const startupTime = 1200 * time.Millisecond

// start leaves the program running when Nemesis is closed.
func start(ctx context.Context, program string, args []string) error {
	cmd := exec.Command(program, args...)
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("%s did not start: %w", filepath.Base(program), err)
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	select {
	case err := <-ended:
		if err != nil {
			return fmt.Errorf("%s ended at once: %w", filepath.Base(program), err)
		}
	case <-time.After(startupTime):
	case <-ctx.Done():
	}
	return nil
}

// codeEditors open every kind of text, but few of them tell the system so.
var codeEditors = []string{
	"code", "code-insiders", "code-oss", "codium", "vscodium", "cursor", "windsurf", "zed", "zeditor",
	"subl", "sublime_text", "notepad++", "notepad", "kate", "kwrite", "gnome-text-editor", "gedit", "mousepad", "xed", "pluma",
	"geany", "featherpad", "leafpad", "l3afpad", "lapce", "pulsar", "atom", "gvim", "emacs", "textadept", "bbedit", "textmate",
}

func isCodeEditor(program string) bool {
	name := strings.ToLower(filepath.Base(program))
	for _, ext := range []string{".exe", ".app"} {
		name = strings.TrimSuffix(name, ext)
	}
	return slices.Contains(codeEditors, name)
}

// tidy drops programs that are listed twice and sorts by name.
func tidy(all []App) []App {
	out := []App{}
	for _, app := range all {
		if !slices.ContainsFunc(out, func(o App) bool { return o.ID == app.ID || o.Name == app.Name && sameProgram(o.Path, app.Path) }) {
			if app.Extensions == nil {
				app.Extensions = []string{}
			}
			out = append(out, app)
		}
	}
	slices.SortStableFunc(out, func(a, b App) int {
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out
}

const maxIcon = 512 << 10

func iconData(file string) string {
	kind := map[string]string{".svg": "image/svg+xml", ".png": "image/png"}[strings.ToLower(filepath.Ext(file))]
	info, err := os.Stat(file)
	if kind == "" || err != nil || !info.Mode().IsRegular() || info.Size() > maxIcon {
		return ""
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return ""
	}
	return "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(raw)
}
