package app

import (
	"klustr/internal/apps"
	"klustr/internal/servers"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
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

// OpenServerFileWith opens a file of a server with an application, as a copy
// whose changes are uploaded. A large one needs large.
func (a *App) OpenServerFileWith(linkID, file, appID, appName string, large bool) (servers.Edit, error) {
	edit, err := a.servers.OpenEdit(a.ctx, linkID, file, appID, appName, large)
	if err != nil {
		return edit, err
	}
	if err := a.apps.Open(a.ctx, appID, edit.Local); err != nil {
		if !edit.Pending() {
			_ = a.servers.CloseEdit(edit.ID)
		}
		return edit, err
	}
	return edit, nil
}

func (a *App) ListServerEdits() []servers.Edit { return a.servers.Edits() }

// UploadServerEdit and ReplaceWithServerEdit return at once and report through
// servers:edit events.
func (a *App) UploadServerEdit(id string) error { return a.servers.UploadEdit(id) }

func (a *App) ReplaceWithServerEdit(id string) error { return a.servers.ReplaceWithEdit(id) }

// FlushServerEdits waits, and returns what could not be uploaded.
func (a *App) FlushServerEdits(ids []string) []servers.Edit {
	return a.servers.FlushEdits(a.ctx, ids)
}

// CloseServerEdit deletes the copy, also when it was not uploaded.
func (a *App) CloseServerEdit(id string) error { return a.servers.CloseEdit(id) }

// KeepServerEdit asks for a folder and saves the copy there. It returns "" when
// the user cancels.
func (a *App) KeepServerEdit(id string) (string, error) {
	dir, err := a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseDirectories: true,
		CanCreateDirectories: true,
		Title:                "Select where to keep your version",
	}).PromptForSingleSelection()
	if err != nil || dir == "" {
		return "", err
	}
	return a.servers.KeepEdit(id, dir)
}

// CloseMainWindow closes it without asking about edits again.
func (a *App) CloseMainWindow() {
	a.closing.Store(true)
	if a.main != nil {
		a.main.Close()
	}
}

// AskAboutEdits keeps the main window open while something saved in another
// application is not uploaded; the frontend then asks. It is no method, so that
// it does not become a binding.
func AskAboutEdits(a *App, main *application.WebviewWindow) {
	a.main = main
	main.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if a.closing.Load() {
			return
		}
		if n := a.servers.PendingEdits(); n > 0 {
			e.Cancel()
			a.emit("servers:edits-closing", n)
		}
	})
}
