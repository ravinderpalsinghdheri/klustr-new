//go:build darwin

package apps

import (
	"os"
	"path/filepath"
	"strings"
)

// discover lists the bundles in the usual folders. What they open is not
// looked up, so only known editors are recommended.
func discover() List {
	home, _ := os.UserHomeDir()
	all := []App{}
	for _, dir := range []string{"/Applications", filepath.Join(home, "Applications"), "/System/Applications"} {
		bundles, _ := filepath.Glob(filepath.Join(dir, "*.app"))
		for _, bundle := range bundles {
			name := strings.TrimSuffix(filepath.Base(bundle), ".app")
			text := isCodeEditor(bundle) || name == "Visual Studio Code" || name == "Sublime Text" || name == "TextEdit"
			var extensions []string
			if name == "Preview" {
				extensions = []string{"png", "jpg", "jpeg", "gif", "webp", "bmp", "pdf"}
			}
			all = append(all, App{ID: bundle, Name: name, Path: bundle, Text: text, Extensions: extensions,
				line: func(file string) []string { return []string{"/usr/bin/open", "-a", bundle, file} }})
		}
	}
	return List{Apps: tidy(all), Defaults: map[string]string{}}
}
