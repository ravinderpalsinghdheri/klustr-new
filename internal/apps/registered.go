package apps

import (
	"path/filepath"
	"slices"
	"strings"
)

// commandProgram takes the program out of a command of the Windows registry,
// such as "C:\Program Files\X\x.exe" "%1". Unquoted ones may have spaces too.
func commandProgram(command string) string {
	command = strings.TrimSpace(command)
	if rest, ok := strings.CutPrefix(command, `"`); ok {
		program, _, _ := strings.Cut(rest, `"`)
		return program
	}
	if at := strings.Index(strings.ToLower(command), ".exe"); at >= 0 {
		return command[:at+len(".exe")]
	}
	program, _, _ := strings.Cut(command, " ")
	return program
}

// knownNames are for programs that do not tell their own.
var knownNames = map[string]string{
	"code": "Visual Studio Code", "code - insiders": "Visual Studio Code Insiders", "vscodium": "VSCodium", "notepad++": "Notepad++",
	"sublime_text": "Sublime Text", "kate": "Kate", "notepad": "Notepad", "wordpad": "WordPad", "mspaint": "Paint",
}

func nameOfProgram(program string) string {
	// Not filepath.Base, which only knows the separator of its own system.
	base := program[strings.LastIndexAny(program, `\/`)+1:]
	base = strings.TrimSuffix(base, filepath.Ext(base))
	if name := knownNames[strings.ToLower(base)]; name != "" {
		return name
	}
	return base
}

// addProgram adds a program, or what is new about one that is already known.
func addProgram(all []App, program, name string, extensions []string) []App {
	i := slices.IndexFunc(all, func(a App) bool { return strings.EqualFold(a.Path, program) })
	if i < 0 {
		if name == "" {
			name = nameOfProgram(program)
		}
		return append(all, App{ID: program, Name: name, Path: program, Text: isCodeEditor(program), Extensions: extensions})
	}
	for _, ext := range extensions {
		if !slices.Contains(all[i].Extensions, ext) {
			all[i].Extensions = append(all[i].Extensions, ext)
		}
	}
	return all
}
