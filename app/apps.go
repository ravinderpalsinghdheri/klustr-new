package app

import (
	"klustr/internal/apps"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// ListApps finds the installed applications that take files. They are looked
// for once, and again with refresh.
func (a *App) ListApps(refresh bool) apps.List {
	return a.apps.List(refresh)
}

// OpenLocalFile opens a file of this computer with one of those applications.
func (a *App) OpenLocalFile(appID, file string) error {
	return a.apps.Open(a.ctx, appID, file)
}

// PickApp asks for a program. Its ID is "" when the user cancels.
func (a *App) PickApp() (apps.App, error) {
	program, err := a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles: true,
		Title:          "Select an application",
	}).PromptForSingleSelection()
	if err != nil || program == "" {
		return apps.App{Extensions: []string{}}, err
	}
	return a.apps.Pick(program)
}
