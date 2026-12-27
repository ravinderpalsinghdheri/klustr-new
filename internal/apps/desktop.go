package apps

import (
	"bufio"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// The freedesktop.org way to describe applications, used on Linux.

type xdg struct {
	// data and config are searched in this order; the first find counts.
	data, config []string
	desktops     []string
}

func xdgFromEnv() xdg {
	home, _ := os.UserHomeDir()
	or := func(value, fallback string) string {
		if value == "" {
			return fallback
		}
		return value
	}
	x := xdg{
		data:   []string{or(os.Getenv("XDG_DATA_HOME"), filepath.Join(home, ".local/share"))},
		config: []string{or(os.Getenv("XDG_CONFIG_HOME"), filepath.Join(home, ".config"))},
	}
	x.data = append(x.data, filepath.SplitList(or(os.Getenv("XDG_DATA_DIRS"), "/usr/local/share:/usr/share"))...)
	// The session does not always name these.
	x.data = append(x.data, filepath.Join(home, ".local/share/flatpak/exports/share"),
		"/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop", "/usr/local/share", "/usr/share")
	x.config = append(x.config, filepath.SplitList(or(os.Getenv("XDG_CONFIG_DIRS"), "/etc/xdg"))...)
	for i, dir := range x.data {
		x.data[i] = filepath.Clean(dir)
	}
	seen := map[string]bool{}
	x.data = slices.DeleteFunc(x.data, func(dir string) bool {
		again := seen[dir] || !filepath.IsAbs(dir)
		seen[dir] = true
		return again
	})
	x.desktops = strings.Split(strings.ToLower(os.Getenv("XDG_CURRENT_DESKTOP")), ":")
	return x
}

func (x xdg) discover() List {
	globs := x.globs()
	byID := map[string]App{}
	seen := map[string]bool{}
	all := []App{}
	for _, data := range x.data {
		root := filepath.Join(data, "applications")
		_ = filepath.WalkDir(root, func(file string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || filepath.Ext(file) != ".desktop" {
				return nil
			}
			rel, _ := filepath.Rel(root, file)
			id := strings.ReplaceAll(filepath.ToSlash(rel), "/", "-")
			if seen[id] {
				return nil
			}
			seen[id] = true
			entry := readSections(file)["Desktop Entry"]
			app, ok := appOf(id, entry)
			if !ok {
				return nil
			}
			for _, mime := range splitList(entry["MimeType"]) {
				app.Extensions = append(app.Extensions, globs[mime]...)
				app.Text = app.Text || mime == "text/plain"
			}
			slices.Sort(app.Extensions)
			app.Extensions = slices.Compact(app.Extensions)
			app.Icon = x.icon(entry["Icon"])
			byID[id] = app
			all = append(all, app)
			return nil
		})
	}
	return List{Apps: tidy(all), Defaults: x.defaults(globs, byID)}
}

// appOf leaves out what is hidden, does not take files, or is not installed.
func appOf(id string, entry map[string]string) (App, bool) {
	is := func(key string) bool { return entry[key] == "true" }
	if entry["Type"] != "Application" || entry["Name"] == "" || is("Hidden") || is("NoDisplay") || is("Terminal") {
		return App{}, false
	}
	if try := entry["TryExec"]; try != "" {
		if _, err := exec.LookPath(try); err != nil {
			return App{}, false
		}
	}
	words := splitExec(entry["Exec"])
	if len(words) == 0 || !slices.ContainsFunc(words, takesFile) {
		return App{}, false
	}
	// "env NAME=value program": the program is what has to be there.
	at := 0
	if filepath.Base(words[0]) == "env" {
		for at = 1; at < len(words) && strings.Contains(words[at], "="); at++ {
		}
		if at == len(words) || strings.HasPrefix(words[at], "-") {
			return App{}, false
		}
	}
	program, err := exec.LookPath(words[at])
	if err != nil || !filepath.IsAbs(program) || runsItsFile(program, words[at+1:]) {
		return App{}, false
	}
	app := App{ID: id, Name: entry["Name"], Path: program, Text: isCodeEditor(program)}
	launcher, rest := program, words[at+1:]
	if at > 0 {
		env, err := exec.LookPath("env")
		if err != nil {
			return App{}, false
		}
		launcher, rest = env, append(slices.Clone(words[1:at]), append([]string{program}, words[at+1:]...)...)
	}
	app.line = func(file string) []string { return append([]string{launcher}, fillExec(rest, app.Name, file)...) }
	return app, true
}

// runsItsFile spots entries such as "java -jar %f". A script of the application
// itself, as in "python3 /usr/share/x/main.py %f", is fine.
func runsItsFile(program string, args []string) bool {
	if !isRunner(program) {
		return false
	}
	for _, arg := range args {
		if takesFile(arg) {
			return true
		}
		if filepath.IsAbs(arg) {
			return strings.Contains(strings.ToLower(filepath.Base(program)), "wine")
		}
	}
	return true
}

func takesFile(word string) bool {
	return slices.Contains([]string{"%f", "%F", "%u", "%U"}, word)
}

func fillExec(words []string, name, file string) []string {
	out := []string{}
	for _, word := range words {
		switch word {
		case "%f", "%F":
			out = append(out, file)
		case "%u", "%U":
			out = append(out, (&url.URL{Scheme: "file", Path: file}).String())
		case "%c":
			out = append(out, name)
		case "%i", "%k", "%d", "%D", "%n", "%N", "%v", "%m":
		default:
			out = append(out, strings.ReplaceAll(word, "%%", "%"))
		}
	}
	return out
}

// splitExec cuts an Exec line into words. Double quotes hold one together.
func splitExec(line string) []string {
	var words []string
	var word strings.Builder
	open, quoted := false, false
	for i := 0; i < len(line); i++ {
		c := line[i]
		switch {
		case quoted && c == '\\' && i+1 < len(line):
			i++
			word.WriteByte(line[i])
		case c == '"':
			quoted, open = !quoted, true
		case !quoted && (c == ' ' || c == '\t'):
			if open {
				words = append(words, word.String())
				word.Reset()
			}
			open = false
		default:
			word.WriteByte(c)
			open = true
		}
	}
	if open {
		words = append(words, word.String())
	}
	return words
}

// readSections reads the [Section] key=value files of the desktop.
func readSections(file string) map[string]map[string]string {
	out := map[string]map[string]string{}
	f, err := os.Open(file)
	if err != nil {
		return out
	}
	defer f.Close()
	var section map[string]string
	lines := bufio.NewScanner(f)
	lines.Buffer(nil, 1<<20)
	unescape := strings.NewReplacer(`\\`, `\`, `\s`, " ", `\t`, "\t", `\n`, "\n", `\r`, "\r")
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = map[string]string{}
			if name := line[1 : len(line)-1]; out[name] == nil {
				out[name] = section
			}
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok || section == nil || strings.HasPrefix(line, "#") {
			continue
		}
		section[strings.TrimSpace(key)] = unescape.Replace(strings.TrimSpace(value))
	}
	return out
}

func splitList(value string) []string {
	return slices.DeleteFunc(strings.Split(value, ";"), func(s string) bool { return s == "" })
}

// globs maps each MIME type to its extensions.
func (x xdg) globs() map[string][]string {
	out := map[string][]string{}
	for _, data := range x.data {
		raw, err := os.ReadFile(filepath.Join(data, "mime/globs2"))
		if err != nil {
			continue
		}
		for line := range strings.Lines(string(raw)) {
			// 50:text/plain:*.txt
			parts := strings.Split(strings.TrimSpace(line), ":")
			if len(parts) < 3 {
				continue
			}
			ext, ok := strings.CutPrefix(parts[2], "*.")
			if ok && !strings.ContainsAny(ext, "*?[.") && !slices.Contains(out[parts[1]], strings.ToLower(ext)) {
				out[parts[1]] = append(out[parts[1]], strings.ToLower(ext))
			}
		}
	}
	return out
}

func (x xdg) defaults(globs map[string][]string, apps map[string]App) map[string]string {
	var files []string
	names := []string{}
	for _, desktop := range x.desktops {
		if desktop != "" {
			names = append(names, desktop+"-mimeapps.list")
		}
	}
	names = append(names, "mimeapps.list")
	for _, dir := range x.config {
		for _, name := range names {
			files = append(files, filepath.Join(dir, name))
		}
	}
	for _, dir := range x.data {
		for _, name := range names {
			files = append(files, filepath.Join(dir, "applications", name))
		}
	}
	out := map[string]string{}
	for _, file := range files {
		for mime, list := range readSections(file)["Default Applications"] {
			for _, id := range splitList(list) {
				if _, ok := apps[id]; !ok {
					continue
				}
				for _, ext := range globs[mime] {
					if out[ext] == "" {
						out[ext] = id
					}
				}
				break
			}
		}
	}
	return out
}

// icon finds a picture that is not too small, and prefers one that scales.
func (x xdg) icon(name string) string {
	if name == "" {
		return ""
	}
	if filepath.IsAbs(name) {
		return iconData(name)
	}
	// Anything else would lead out of the icon folders.
	if filepath.Base(name) != name {
		return ""
	}
	for _, data := range x.data {
		for _, theme := range []string{"hicolor", "Yaru", "Adwaita", "breeze", "Papirus", "elementary"} {
			for _, size := range []string{"scalable", "48x48", "64x64", "128x128", "256x256", "32x32"} {
				for _, ext := range []string{".svg", ".png"} {
					if found := iconData(filepath.Join(data, "icons", theme, size, "apps", name+ext)); found != "" {
						return found
					}
				}
			}
		}
		for _, file := range []string{name + ".svg", name + ".png", name} {
			if found := iconData(filepath.Join(data, "pixmaps", file)); found != "" {
				return found
			}
		}
	}
	return ""
}
