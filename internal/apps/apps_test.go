package apps

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func put(t *testing.T, file, text string, mode os.FileMode) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
	return file
}

func needsUnix(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("desktop files are not used on Windows")
	}
}

func desktopFile(lines ...string) string {
	return "[Desktop Entry]\nType=Application\n" + strings.Join(lines, "\n") + "\n[Desktop Action new]\nName=Other\nExec=/nowhere %F\n"
}

func TestDiscover(t *testing.T) {
	needsUnix(t)
	home, system := t.TempDir(), t.TempDir()
	program := func(name string) string { return put(t, system+"/bin/"+name, "#!/bin/sh\n", 0o755) }
	kate, code, viewer := program("kate"), program("code"), program("viewer")
	entry := func(root, id string, lines ...string) {
		put(t, root+"/applications/"+id, desktopFile(lines...), 0o644)
	}
	entry(system, "kde/kate.desktop", "Name=Kate", "Exec="+kate+" -b %U", "Icon=kate", "MimeType=text/plain;application/yaml;")
	entry(system, "code.desktop", "Name=Code", "Exec=env A=1 "+code+" --new %F", "MimeType=application/x-code;")
	entry(system, "code-copy.desktop", "Name=Code", "Exec="+code+" %F")
	entry(system, "viewer.desktop", "Name=Viewer", "Exec="+viewer+" %f", "MimeType=image/png;")
	entry(home, "viewer.desktop", "Name=My Viewer", "Exec="+viewer+" %f", "MimeType=image/png;")
	entry(system, "gone.desktop", "Name=Gone", "Exec="+system+"/bin/gone %f")
	entry(system, "tried.desktop", "Name=Tried", "TryExec="+system+"/bin/gone", "Exec="+viewer+" %f")
	entry(system, "nofile.desktop", "Name=No file", "Exec="+viewer)
	entry(system, "terminal.desktop", "Name=Vim", "Terminal=true", "Exec="+viewer+" %f")
	entry(system, "hidden.desktop", "Name=Handler", "NoDisplay=true", "Exec="+viewer+" %f")
	entry(system, "shell.desktop", "Name=Shell", "Exec=sh %f")
	put(t, system+"/mime/globs2", "# x\n50:text/plain:*.txt\n50:application/yaml:*.yaml\n50:application/yaml:*.yml\n50:image/png:*.png\n50:a/b:*.tar.gz\n", 0o644)
	put(t, system+"/icons/hicolor/48x48/apps/kate.png", "png", 0o644)
	put(t, home+"/config/mimeapps.list", "[Default Applications]\nimage/png=gone.desktop;viewer.desktop;\n", 0o644)
	put(t, system+"/applications/kde-mimeapps.list", "[Default Applications]\ntext/plain=kde-kate.desktop\nimage/png=kde-kate.desktop\n", 0o644)

	x := xdg{data: []string{home, system}, config: []string{home + "/config"}, desktops: []string{"kde"}}
	list := x.discover()
	names := []string{}
	for _, app := range list.Apps {
		names = append(names, app.ID+"="+app.Name)
	}
	if want := []string{"code-copy.desktop=Code", "kde-kate.desktop=Kate", "viewer.desktop=My Viewer"}; !slices.Equal(names, want) {
		t.Fatalf("found %v, want %v", names, want)
	}
	app := list.Apps[1]
	if !app.Text || !slices.Equal(app.Extensions, []string{"txt", "yaml", "yml"}) || app.Icon != "data:image/png;base64,cG5n" {
		t.Errorf("kate = %+v", app)
	}
	if got := app.line("/a b/c.txt"); !slices.Equal(got, []string{kate, "-b", "file:///a%20b/c.txt"}) {
		t.Errorf("line = %q", got)
	}
	if !list.Apps[0].Text || list.Apps[2].Text {
		t.Error("only editors take any text")
	}
	if want := map[string]string{"txt": "kde-kate.desktop", "png": "viewer.desktop"}; len(list.Defaults) != 2 || list.Defaults["txt"] != want["txt"] || list.Defaults["png"] != want["png"] {
		t.Errorf("defaults = %v", list.Defaults)
	}
	env, ok := appOf("e.desktop", map[string]string{"Type": "Application", "Name": "E", "Exec": "env A=1 " + code + " %F"})
	if !ok || env.Path != code || !slices.Equal(env.line("/f")[1:], []string{"A=1", code, "/f"}) {
		t.Errorf("env = %+v, %v", env, ok)
	}
}

func TestSplitExec(t *testing.T) {
	for line, want := range map[string][]string{
		`a "b c" %f`:       {"a", "b c", "%f"},
		`"/o p/x" "q\"r"`:  {"/o p/x", `q"r`},
		`  a   "" b `:      {"a", "", "b"},
		`a --name="x y" z`: {"a", "--name=x y", "z"},
	} {
		if got := splitExec(line); !slices.Equal(got, want) {
			t.Errorf("%s = %q", line, got)
		}
	}
	if got := fillExec([]string{"%i", "--t=%%", "%c", "%f", "%u"}, "N", "/a#b"); !slices.Equal(got, []string{"--t=%", "N", "/a#b", "file:///a%23b"}) {
		t.Errorf("%q", got)
	}
}

func TestCommandProgram(t *testing.T) {
	for command, want := range map[string]string{
		`"C:\Program Files\X\x.exe" "%1"`:           `C:\Program Files\X\x.exe`,
		`C:\Program Files\X\X.EXE /p %1`:            `C:\Program Files\X\X.EXE`,
		`C:\Windows\system32\NOTEPAD.EXE %1`:        `C:\Windows\system32\NOTEPAD.EXE`,
		`rundll32 "C:\x.dll", ImageView_Fullscreen`: `rundll32`,
		``: ``,
	} {
		if got := commandProgram(command); got != want {
			t.Errorf("%s = %s", command, got)
		}
	}
	all := addProgram(nil, `C:\N\notepad++.exe`, "", []string{"txt"})
	all = addProgram(all, `c:\n\Notepad++.exe`, "Other", []string{"txt", "log"})
	if len(all) != 1 || all[0].Name != "Notepad++" || !slices.Equal(all[0].Extensions, []string{"txt", "log"}) {
		t.Errorf("%+v", all)
	}
}

func TestOpen(t *testing.T) {
	needsUnix(t)
	dir := t.TempDir()
	file := put(t, dir+"/my file;$(touch x).txt", "text", 0o755)
	seen := dir + "/seen"
	editor := put(t, dir+"/editor", "#!/bin/sh\nprintf '%s|' \"$#\" \"$1\" > "+seen+"\n", 0o755)
	f := &Finder{found: true, list: List{Apps: []App{{ID: "e", Name: "E", Path: editor}, {ID: "old", Name: "Old", Path: dir + "/gone"}}}}
	for _, id := range []string{"e", editor} {
		_ = os.Remove(seen)
		if err := f.Open(t.Context(), id, file); err != nil {
			t.Fatal(err)
		}
		if raw, _ := os.ReadFile(seen); string(raw) != "1|"+file+"|" {
			t.Errorf("%s got %q", id, raw)
		}
	}
	bad := put(t, dir+"/bad", "#!/bin/sh\nexit 3\n", 0o755)
	slow := put(t, dir+"/slow", "#!/bin/sh\nsleep 3\n", 0o755)
	plain := put(t, dir+"/plain", "x", 0o644)
	_ = os.Symlink("/bin/sh", dir+"/innocent")
	for _, c := range []struct{ id, file, want string }{
		{"old", file, "Old is no longer installed"},
		{"unknown.desktop", file, "no longer installed"},
		{dir + "/gone", file, "not there any more"},
		{plain, file, "not a program"},
		{"/bin/sh", file, "would run the file"},
		{dir + "/innocent", file, "would run the file"},
		{bad, file, "ended at once"},
		{"e", dir, "not a regular file"},
		{"e", "x.txt", "not a full path"},
		{"e", dir + "/none", "no such file"},
	} {
		if err := f.Open(t.Context(), c.id, c.file); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s %s: %v, want %q", c.id, c.file, err, c.want)
		}
	}
	began := time.Now()
	if err := f.Open(t.Context(), slow, file); err != nil || time.Since(began) > 2*time.Second+startupTime {
		t.Errorf("a running editor: %v after %s", err, time.Since(began))
	}
	if app, err := f.Pick(editor); err != nil || app.ID != "e" {
		t.Errorf("a known program = %+v, %v", app, err)
	}
	if app, err := f.Pick(slow); err != nil || app.ID != slow || app.Name != "slow" {
		t.Errorf("a new program = %+v, %v", app, err)
	}
	if _, err := f.Pick("/bin/sh"); err == nil {
		t.Error("a shell was accepted")
	}
}
