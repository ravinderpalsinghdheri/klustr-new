package app

import (
	"encoding/base64"
	"path/filepath"
	"slices"

	"klustr/internal/kube"
	"klustr/internal/servers"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

func (a *App) ListServers() ([]servers.Server, error) {
	return a.servers.List()
}

// AddServer saves a new server. secret is its password or key passphrase; it
// stays in memory.
func (a *App) AddServer(server servers.Server, secret string) (servers.Server, error) {
	return a.servers.Add(server, secret)
}

func (a *App) UpdateServer(server servers.Server) (servers.Server, error) {
	return a.servers.Update(server)
}

func (a *App) RemoveServer(id string) error {
	return a.servers.Remove(id)
}

func (a *App) ListServerGroups() []servers.Group {
	return a.servers.Groups()
}

// SaveServerGroup creates a group with its servers, or renames and describes
// the one with its ID.
func (a *App) SaveServerGroup(group servers.Group) (servers.Group, error) {
	return a.servers.SaveGroup(group)
}

func (a *App) AddServersToGroup(groupID string, serverIDs []string) error {
	return a.servers.AddToGroup(groupID, serverIDs)
}

// RemoveServerFromGroup and RemoveServerGroup leave the servers in the list.
func (a *App) RemoveServerFromGroup(groupID, serverID string) error {
	return a.servers.RemoveFromGroup(groupID, serverID)
}

func (a *App) RemoveServerGroup(id string) error {
	return a.servers.RemoveGroup(id)
}

func (a *App) SetServerGroups(serverID string, groupIDs []string) error {
	return a.servers.SetServerGroups(serverID, groupIDs)
}

func (a *App) SetServerSecret(id, secret string) error {
	return a.servers.SetSecret(id, secret)
}

func (a *App) SetServersReadOnly(readOnly bool) {
	a.servers.SetReadOnly(readOnly)
}

func (a *App) CheckServer(id string, retry bool) (servers.Status, error) {
	return a.servers.Check(a.ctx, id, retry)
}

// CheckPort tests a TCP connection from this computer, to any host.
func (a *App) CheckPort(host string, port, timeoutSeconds int) (servers.PortCheck, error) {
	return servers.CheckPort(a.ctx, host, port, timeoutSeconds)
}

// DisconnectServer closes the SSH connection to a server and every shell on it.
func (a *App) DisconnectServer(id string) error {
	return a.servers.Disconnect(id)
}

func (a *App) TrustServerHostKey(id, fingerprint string) error {
	return a.servers.TrustHostKey(id, fingerprint)
}

func (a *App) ForgetServerHostKey(id string) error {
	return a.servers.ForgetHostKey(id)
}

func (a *App) ListServerServices(id string) ([]servers.Service, error) {
	return a.servers.Services(a.ctx, id)
}

func (a *App) RunServerServiceAction(id, service, action string) error {
	return a.servers.ServiceAction(a.ctx, id, service, action)
}

func (a *App) GetServerLogs(id, service string, lines int) (string, error) {
	return a.servers.Logs(a.ctx, id, service, lines)
}

func (a *App) CheckServerUpdates(id string, refresh bool) (servers.Updates, error) {
	return a.servers.CheckUpdates(a.ctx, id, refresh)
}

// InstallServerUpdates returns at once; progress arrives as servers:task events.
func (a *App) InstallServerUpdates(id string) (servers.Task, error) {
	return a.servers.InstallUpdates(a.ctx, id)
}

func (a *App) RebootServer(id string) error {
	return a.servers.Power(a.ctx, id, true)
}

func (a *App) ShutDownServer(id string) error {
	return a.servers.Power(a.ctx, id, false)
}

func (a *App) ListRunbooks() []servers.Runbook {
	return a.servers.Runbooks()
}

func (a *App) SaveRunbook(runbook servers.Runbook) (servers.Runbook, error) {
	return a.servers.SaveRunbook(runbook)
}

func (a *App) RemoveRunbook(id string) error {
	return a.servers.RemoveRunbook(id)
}

func (a *App) RunRunbook(id string, serverIDs []string) ([]servers.Task, error) {
	return a.servers.RunRunbook(a.ctx, id, serverIDs)
}

func (a *App) ListServerTasks() []servers.Task {
	return a.servers.Tasks()
}

func (a *App) CancelServerTask(id string) error {
	return a.servers.CancelTask(id)
}

func (a *App) ListLocalSSHKeys() []servers.LocalKey {
	return a.servers.LocalKeys()
}

func (a *App) AddLocalSSHKey(name, path, passphrase string) error {
	return a.servers.AddKey(name, path, passphrase)
}

func (a *App) RenameLocalSSHKey(fingerprint, name string) error {
	return a.servers.RenameKey(fingerprint, name)
}

func (a *App) RemoveLocalSSHKey(fingerprint string) error {
	return a.servers.RemoveKey(fingerprint)
}

func (a *App) InstallServerKey(id, fingerprint string) error {
	return a.servers.InstallKey(a.ctx, id, fingerprint)
}

// PickPrivateKeyFile returns the chosen path, or "" when the user cancels.
func (a *App) PickPrivateKeyFile() (string, error) {
	return a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles: true,
		// The usual place, ~/.ssh, is hidden.
		ShowHiddenFiles: true,
		Title:           "Select a private key file",
	}).PromptForSingleSelection()
}

// OpenServerTerminal streams a login shell over the same events as a local
// terminal; the two kinds of session id never collide. Nothing is sent before
// AttachServerTerminal, or the first prompt could come too early to be seen.
func (a *App) OpenServerTerminal(serverID string, cols, rows int) (string, error) {
	gate := newSessionGate()
	out := kube.NewStreamCoalescer(func(data string) {
		if id := gate.wait(); id != "" {
			a.emit("term:out:"+id, data)
		}
	})
	id, err := a.servers.OpenTerminal(a.ctx, serverID, clampDim(cols), clampDim(rows), out, func(err error) {
		id := gate.wait()
		if id == "" {
			return
		}
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		a.emit("term:close:"+id, msg)
	})
	if err != nil {
		gate.set("")
		return "", err
	}
	a.shells.Store(id, gate)
	return id, nil
}

func (a *App) AttachServerTerminal(sessionID string) {
	a.openGate(sessionID, sessionID)
}

func (a *App) openGate(sessionID, id string) {
	if gate, ok := a.shells.LoadAndDelete(sessionID); ok {
		gate.(*sessionGate).set(id)
	}
}

func (a *App) SendServerTerminalInput(sessionID, data string) {
	a.servers.TerminalInput(sessionID, data)
}

func (a *App) ResizeServerTerminal(sessionID string, cols, rows int) {
	a.servers.ResizeTerminal(sessionID, clampDim(cols), clampDim(rows))
}

func (a *App) StopServerTerminal(sessionID string) {
	a.servers.StopTerminal(sessionID)
	a.openGate(sessionID, "")
}

// OpenFileLink signs in to a server for file transfers alone. The secret stays
// in memory, and "" uses the one that is there already.
func (a *App) OpenFileLink(login servers.FileLogin, secret string) (servers.FileLink, error) {
	return a.servers.OpenFileLink(a.ctx, login, secret)
}

func (a *App) CloseFileLink(id string) (servers.FileLink, error) {
	return a.servers.CloseFileLink(id)
}

func (a *App) ListFileLinks() []servers.FileLink {
	return a.servers.FileLinks()
}

// FileLinkHistory lists what happened to a server's file connections, newest
// first.
func (a *App) FileLinkHistory(serverID string) []servers.LinkEvent {
	return a.servers.FileLinkHistory(serverID)
}

func (a *App) TrustFileLinkHostKey(id, fingerprint string) error {
	return a.servers.TrustFileLinkHostKey(id, fingerprint)
}

// ListServerFiles reads a folder; dir "" is the user's home. In this and the
// calls below, id is a connected server, a file link, or "" for this computer.
func (a *App) ListServerFiles(id, dir string) (servers.FileListing, error) {
	return a.servers.ListFiles(a.ctx, id, dir)
}

func (a *App) CreateServerFolder(id, dir, name string) error {
	return a.servers.CreateFolder(a.ctx, id, dir, name)
}

func (a *App) CreateServerFile(id, dir, name string) error {
	return a.servers.CreateFile(a.ctx, id, dir, name)
}

func (a *App) RenameServerFile(id, dir, name, newName string) error {
	return a.servers.RenameFile(a.ctx, id, dir, name, newName)
}

// ListServerFolders names the folders in dir, to complete a typed path.
func (a *App) ListServerFolders(id, dir string) (servers.FolderNames, error) {
	return a.servers.ListFolders(a.ctx, id, dir)
}

// ServerFileAccess reads who owns files, and their permissions.
func (a *App) ServerFileAccess(id, dir string, names []string) (servers.FileAccess, error) {
	return a.servers.ReadAccess(a.ctx, id, dir, names)
}

func (a *App) ChangeServerFileAccess(id, dir string, names []string, change servers.AccessChange, sudoPassword string) error {
	return a.servers.ChangeAccess(a.ctx, id, dir, names, change, sudoPassword)
}

// ResolveServerAccount looks up a user or group by name, or by ID when numeric.
func (a *App) ResolveServerAccount(id, text string, group, numeric bool) (servers.Account, error) {
	return a.servers.ResolveAccount(a.ctx, id, text, group, numeric)
}

func (a *App) CheckServerSudo(id string) (servers.SudoAccess, error) {
	return a.servers.CheckSudo(a.ctx, id)
}

// CountServerTree can take some seconds.
func (a *App) CountServerTree(id, dir string, names []string) (servers.TreeCount, error) {
	return a.servers.CountTree(a.ctx, id, dir, names)
}

// CompressServerFiles and ExtractServerArchive return at once and report
// through servers:transfer events.
func (a *App) CompressServerFiles(id, dir string, names []string, toDir, archive string, replace bool) (servers.Transfer, error) {
	return a.servers.CompressFiles(a.ctx, id, dir, names, toDir, archive, replace)
}

func (a *App) ExtractServerArchive(id, dir, name, toDir, folder string) (servers.Transfer, error) {
	return a.servers.ExtractArchive(a.ctx, id, dir, name, toDir, folder)
}

func (a *App) ReadServerTextFile(id, file string) (servers.TextFile, error) {
	return a.servers.ReadTextFile(a.ctx, id, file)
}

// ReadServerImage returns the file as base64.
func (a *App) ReadServerImage(id, file string) (string, error) {
	raw, err := a.servers.ReadImageFile(a.ctx, id, file)
	return base64.StdEncoding.EncodeToString(raw), err
}

func (a *App) SaveServerTextFile(id, file, text string, opened servers.TextFile, force bool) (servers.TextFile, error) {
	return a.servers.SaveTextFile(a.ctx, id, file, text, opened, force)
}

// DeleteServerFiles returns at once; like every transfer it reports through
// servers:transfer events.
func (a *App) DeleteServerFiles(id, dir string, names []string) (servers.Transfer, error) {
	return a.servers.DeleteFiles(a.ctx, id, dir, names)
}

// CountHiddenServerFiles looks into the folders among names, which can take
// some seconds.
func (a *App) CountHiddenServerFiles(id, dir string, names []string) (servers.HiddenItems, error) {
	return a.servers.CountHidden(a.ctx, id, dir, names)
}

// FreeServerSpace is -1 where the place does not say.
func (a *App) FreeServerSpace(id, dir string) (int64, error) {
	return a.servers.FreeSpace(a.ctx, id, dir)
}

func (a *App) CheckServerTransfer(request servers.TransferRequest) ([]string, error) {
	return a.servers.TransferConflicts(a.ctx, request)
}

func (a *App) StartServerTransfer(request servers.TransferRequest) (servers.Transfer, error) {
	return a.servers.StartTransfer(a.ctx, request)
}

func (a *App) ListServerTransfers() []servers.Transfer {
	return a.servers.Transfers()
}

func (a *App) CancelServerTransfer(id string) error {
	return a.servers.CancelTransfer(id)
}

func (a *App) PauseServerTransfer(id string) error {
	return a.servers.PauseTransfer(id)
}

func (a *App) RetryServerTransfer(id string) (servers.Transfer, error) {
	return a.servers.RetryTransfer(a.ctx, id)
}

func (a *App) RemoveServerTransfer(id string) error {
	return a.servers.RemoveTransfer(id)
}

// LocalSelection is what the user picked or dropped, by the folder it is in.
type LocalSelection struct {
	Dir   string   `json:"dir"`
	Names []string `json:"names"`
}

func groupByFolder(paths []string) []LocalSelection {
	out := []LocalSelection{}
	for _, p := range paths {
		dir, name := filepath.Dir(p), filepath.Base(p)
		i := slices.IndexFunc(out, func(s LocalSelection) bool { return s.Dir == dir })
		if i < 0 {
			i, out = len(out), append(out, LocalSelection{Dir: dir})
		}
		out[i].Names = append(out[i].Names, name)
	}
	return out
}

// PickUploads asks for files, or for folders, to upload. It returns an empty
// list when the user cancels.
func (a *App) PickUploads(folders bool) ([]LocalSelection, error) {
	title := "Select files to upload"
	if folders {
		title = "Select folders to upload"
	}
	paths, err := a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles:       !folders,
		CanChooseDirectories: folders,
		Title:                title,
	}).PromptForMultipleSelection()
	return groupByFolder(paths), err
}

// PickDownloadFolder returns "" when the user cancels.
func (a *App) PickDownloadFolder() (string, error) {
	return a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseDirectories: true,
		CanCreateDirectories: true,
		Title:                "Select where to save the download",
	}).PromptForSingleSelection()
}

// WatchFileDrops reports files dropped from the desktop onto an element marked
// with data-file-drop-target, by that element's id. It is no method, so that it
// does not become a binding.
func WatchFileDrops(a *App, window *application.WebviewWindow) {
	window.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		target := e.Context().DropTargetDetails()
		if files := e.Context().DroppedFiles(); target != nil && len(files) > 0 {
			a.emit("servers:files-dropped", target.ElementID, groupByFolder(files))
		}
	})
}
