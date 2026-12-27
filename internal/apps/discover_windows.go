//go:build windows

package apps

import (
	"slices"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	appPaths     = `Software\Microsoft\Windows\CurrentVersion\App Paths`
	applications = `Software\Classes\Applications`
	fileExts     = `Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts`
)

// editorFolders are where editors install that registered nowhere.
var editorFolders = []string{
	`%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`, `%ProgramFiles%\Microsoft VS Code\Code.exe`,
	`%LOCALAPPDATA%\Programs\VSCodium\VSCodium.exe`, `%ProgramFiles%\VSCodium\VSCodium.exe`,
	`%ProgramFiles%\Notepad++\notepad++.exe`, `%ProgramFiles(x86)%\Notepad++\notepad++.exe`,
	`%ProgramFiles%\Sublime Text\sublime_text.exe`, `%ProgramFiles%\Sublime Text 3\sublime_text.exe`,
	`%ProgramFiles%\Kate\bin\kate.exe`, `%SystemRoot%\System32\notepad.exe`,
}

func discover() List {
	all := []App{}
	add := func(program, name string, extensions []string) {
		if checkProgram(program) == nil {
			all = addProgram(all, program, name, extensions)
		}
	}
	for _, file := range editorFolders {
		if program, err := registry.ExpandString(file); err == nil {
			add(program, "", nil)
		}
	}
	roots := []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE}
	for _, root := range roots {
		for _, exe := range subKeys(root, applications) {
			key := applications + `\` + exe
			name := value(root, key, "FriendlyAppName")
			// An indirect string that would have to be looked up in a library.
			if strings.HasPrefix(name, "@") {
				name = ""
			}
			var extensions []string
			for _, ext := range valueNames(root, key+`\SupportedTypes`) {
				if ext, ok := strings.CutPrefix(strings.ToLower(ext), "."); ok {
					extensions = append(extensions, ext)
				}
			}
			for _, verb := range []string{"open", "edit"} {
				if command := value(root, key+`\shell\`+verb+`\command`, ""); command != "" {
					add(commandProgram(command), name, extensions)
					break
				}
			}
		}
		for _, exe := range subKeys(root, appPaths) {
			if isCodeEditor(exe) {
				add(strings.Trim(value(root, appPaths+`\`+exe, ""), `"`), "", nil)
			}
		}
	}
	defaults := map[string]string{}
	for _, dotted := range subKeys(registry.CURRENT_USER, fileExts) {
		ext, ok := strings.CutPrefix(strings.ToLower(dotted), ".")
		if !ok {
			continue
		}
		class := value(registry.CURRENT_USER, fileExts+`\`+dotted+`\UserChoice`, "ProgId")
		if class == "" {
			class = value(registry.CLASSES_ROOT, dotted, "")
		}
		if class == "" {
			continue
		}
		program := commandProgram(value(registry.CLASSES_ROOT, class+`\shell\open\command`, ""))
		add(program, "", []string{ext})
		if i := slices.IndexFunc(all, func(a App) bool { return strings.EqualFold(a.Path, program) }); i >= 0 {
			defaults[ext] = all[i].ID
		}
	}
	return List{Apps: tidy(all), Defaults: defaults}
}

func subKeys(root registry.Key, path string) []string {
	key, err := registry.OpenKey(root, path, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil
	}
	defer key.Close()
	names, _ := key.ReadSubKeyNames(-1)
	return names
}

func valueNames(root registry.Key, path string) []string {
	key, err := registry.OpenKey(root, path, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer key.Close()
	names, _ := key.ReadValueNames(-1)
	return names
}

func value(root registry.Key, path, name string) string {
	key, err := registry.OpenKey(root, path, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	text, kind, err := key.GetStringValue(name)
	if err != nil {
		return ""
	}
	if kind == registry.EXPAND_SZ {
		if full, err := registry.ExpandString(text); err == nil {
			text = full
		}
	}
	return text
}
