package app

import (
	"context"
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

// SaveServerGroup creates a group with its servers, or changes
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

func (a *App) MoveServerToGroup(serverID, fromID, toID string) error {
	return a.servers.MoveToGroup(serverID, fromID, toID)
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

// ExpireServerReadings makes the next check of every server read everything
// again, also what seldom changes.
func (a *App) ExpireServerReadings() {
	a.servers.ExpireReadings()
}

// GetServerHistory returns the metrics of the last hours, kept on this computer.
func (a *App) GetServerHistory(id string, hours, everySeconds int) ([]servers.MetricSeries, error) {
	return a.servers.MetricsHistory(id, hours, everySeconds)
}

func (a *App) GetServerHistoryInfo() (servers.HistoryInfo, error) {
	return a.servers.HistoryInfo()
}

func (a *App) SetServerHistoryDays(days int) error {
	return a.servers.SetHistoryDays(days)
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
	return a.credentialsChanged(a.servers.AddKey(name, path, passphrase))
}

// AddSSHCertificate lists an SSH user certificate with its private key.
func (a *App) AddSSHCertificate(name, certPath, keyPath, passphrase string) error {
	return a.credentialsChanged(a.servers.AddCertificate(name, certPath, keyPath, passphrase))
}

// InspectSSHKey describes a key file, or a certificate with its key, without
// adding it.
func (a *App) InspectSSHKey(path, certPath, passphrase string) (servers.LocalKey, error) {
	return a.servers.InspectKey(path, certPath, passphrase)
}

func (a *App) NewSSHKeyDestination(name string) servers.KeyDestination {
	return a.servers.NewKeyDestination(name)
}

func (a *App) GenerateSSHKey(name, keyType, passphrase string) (servers.LocalKey, error) {
	key, err := a.servers.GenerateKey(name, keyType, passphrase)
	return key, a.credentialsChanged(err)
}

func (a *App) LocalSSHKeySupport() servers.KeySupport {
	return servers.LocalKeySupport()
}

func (a *App) RenameLocalSSHKey(id, name string) error {
	return a.credentialsChanged(a.servers.RenameKey(id, name))
}

// RemoveLocalSSHKey takes a key off the list and off its servers, which the user
// has seen as serverIDs. The key file stays.
func (a *App) RemoveLocalSSHKey(id string, serverIDs []string) error {
	removed, err := a.servers.RemoveKey(id, serverIDs)
	if err == nil && a.keyRemoved != nil {
		a.keyRemoved(removed)
	}
	return a.credentialsChanged(err)
}

// credentialsChanged tells every window to read the list of credentials again,
// unless the change failed.
func (a *App) credentialsChanged(err error) error {
	if err == nil {
		a.emit("credentials:changed")
	}
	return err
}

func (a *App) InstallServerKey(id, keyID string) error {
	return a.servers.InstallKey(a.ctx, id, keyID)
}

// AssignServerKey tries the key on the server first and changes nothing when it
// is refused.
func (a *App) AssignServerKey(id, keyID, passphrase string) error {
	return a.credentialsChanged(a.servers.AssignKey(a.ctx, id, keyID, passphrase))
}

func (a *App) ListSSHKeyActivity() []servers.KeyActivity {
	return a.servers.KeyActivity()
}

func (a *App) ListServerHostKeys() []servers.HostKeyInfo {
	return a.servers.HostKeys()
}

func (a *App) VerifyServerHostKey(id string) (servers.HostKeyInfo, error) {
	return a.servers.VerifyHostKey(a.ctx, id)
}

// PickPrivateKeyFile returns the chosen path, or "" when the user cancels.
func (a *App) PickPrivateKeyFile() (string, error) {
	return a.pickKeyFile("Select a private key file")
}

func (a *App) PickSSHCertificateFile() (string, error) {
	return a.pickKeyFile("Select an SSH certificate file")
}

func (a *App) pickKeyFile(title string) (string, error) {
	return a.wails.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles: true,
		// The usual place, ~/.ssh, is hidden.
		ShowHiddenFiles: true,
		Title:           title,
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
func (a *App) OpenFileLink(ctx context.Context, login servers.FileLogin, secret string) (servers.FileLink, error) {
	return a.files(ctx).OpenFileLink(a.ctx, login, secret)
}

func (a *App) CloseFileLink(ctx context.Context, id string) (servers.FileLink, error) {
	return a.files(ctx).CloseFileLink(id)
}

func (a *App) ListFileLinks(ctx context.Context) []servers.FileLink {
	return a.files(ctx).FileLinks()
}

// FileLinkHistory lists what happened to a server's file connections, newest
// first.
func (a *App) FileLinkHistory(ctx context.Context, serverID string) []servers.LinkEvent {
	return a.files(ctx).FileLinkHistory(serverID)
}

func (a *App) TrustFileLinkHostKey(ctx context.Context, id, fingerprint string) error {
	return a.files(ctx).TrustFileLinkHostKey(id, fingerprint)
}

// ListServerFiles reads a folder; dir "" is the user's home. In this and the
// calls below, id is a connected server, a file link, or "" for this computer.
func (a *App) ListServerFiles(ctx context.Context, id, dir string) (servers.FileListing, error) {
	return a.files(ctx).ListFiles(a.ctx, id, dir)
}

func (a *App) CreateServerFolder(ctx context.Context, id, dir, name string) error {
	return a.files(ctx).CreateFolder(a.ctx, id, dir, name)
}

func (a *App) CreateServerFile(ctx context.Context, id, dir, name string) error {
	return a.files(ctx).CreateFile(a.ctx, id, dir, name)
}

func (a *App) RenameServerFile(ctx context.Context, id, dir, name, newName string) error {
	return a.files(ctx).RenameFile(a.ctx, id, dir, name, newName)
}

// ListServerFolders names the folders in dir, to complete a typed path.
func (a *App) ListServerFolders(ctx context.Context, id, dir string) (servers.FolderNames, error) {
	return a.files(ctx).ListFolders(a.ctx, id, dir)
}

// ServerFileAccess reads who owns files, and their permissions.
func (a *App) ServerFileAccess(ctx context.Context, id, dir string, names []string) (servers.FileAccess, error) {
	return a.files(ctx).ReadAccess(a.ctx, id, dir, names)
}

func (a *App) ChangeServerFileAccess(ctx context.Context, id, dir string, names []string, change servers.AccessChange, sudoPassword string) error {
	return a.files(ctx).ChangeAccess(a.ctx, id, dir, names, change, sudoPassword)
}

// ResolveServerAccount looks up a user or group by name, or by ID when numeric.
func (a *App) ResolveServerAccount(ctx context.Context, id, text string, group, numeric bool) (servers.Account, error) {
	return a.files(ctx).ResolveAccount(a.ctx, id, text, group, numeric)
}

func (a *App) CheckServerSudo(ctx context.Context, id string) (servers.SudoAccess, error) {
	return a.files(ctx).CheckSudo(a.ctx, id)
}

// CountServerTree can take some seconds.
func (a *App) CountServerTree(ctx context.Context, id, dir string, names []string) (servers.TreeCount, error) {
	return a.files(ctx).CountTree(a.ctx, id, dir, names)
}

// CompressServerFiles and ExtractServerArchive return at once and report
// through servers:transfer events.
func (a *App) CompressServerFiles(ctx context.Context, id, dir string, names []string, toDir, archive string, replace bool) (servers.Transfer, error) {
	return a.files(ctx).CompressFiles(a.ctx, id, dir, names, toDir, archive, replace)
}

func (a *App) ExtractServerArchive(ctx context.Context, id, dir, name, toDir, folder string) (servers.Transfer, error) {
	return a.files(ctx).ExtractArchive(a.ctx, id, dir, name, toDir, folder)
}

func (a *App) ReadServerTextFile(ctx context.Context, id, file string) (servers.TextFile, error) {
	return a.files(ctx).ReadTextFile(a.ctx, id, file)
}

// ReadServerImage returns the file as base64.
func (a *App) ReadServerImage(ctx context.Context, id, file string) (string, error) {
	raw, err := a.files(ctx).ReadImageFile(a.ctx, id, file)
	return base64.StdEncoding.EncodeToString(raw), err
}

func (a *App) SaveServerTextFile(ctx context.Context, id, file, text string, opened servers.TextFile, force bool) (servers.TextFile, error) {
	return a.files(ctx).SaveTextFile(a.ctx, id, file, text, opened, force)
}

// DeleteServerFiles returns at once; like every transfer it reports through
// servers:transfer events.
func (a *App) DeleteServerFiles(ctx context.Context, id, dir string, names []string) (servers.Transfer, error) {
	return a.files(ctx).DeleteFiles(a.ctx, id, dir, names)
}

// CountHiddenServerFiles looks into the folders among names, which can take
// some seconds.
func (a *App) CountHiddenServerFiles(ctx context.Context, id, dir string, names []string) (servers.HiddenItems, error) {
	return a.files(ctx).CountHidden(a.ctx, id, dir, names)
}

// FreeServerSpace is -1 where the place does not say.
func (a *App) FreeServerSpace(ctx context.Context, id, dir string) (int64, error) {
	return a.files(ctx).FreeSpace(a.ctx, id, dir)
}

func (a *App) CheckServerTransfer(ctx context.Context, request servers.TransferRequest) ([]string, error) {
	return a.files(ctx).TransferConflicts(a.ctx, request)
}

func (a *App) StartServerTransfer(ctx context.Context, request servers.TransferRequest) (servers.Transfer, error) {
	return a.files(ctx).StartTransfer(a.ctx, request)
}

func (a *App) ListServerTransfers(ctx context.Context) []servers.Transfer {
	return a.files(ctx).Transfers()
}

func (a *App) CancelServerTransfer(ctx context.Context, id string) error {
	return a.files(ctx).CancelTransfer(id)
}

func (a *App) PauseServerTransfer(ctx context.Context, id string) error {
	return a.files(ctx).PauseTransfer(id)
}

func (a *App) RetryServerTransfer(ctx context.Context, id string) (servers.Transfer, error) {
	return a.files(ctx).RetryTransfer(a.ctx, id)
}

func (a *App) RemoveServerTransfer(ctx context.Context, id string) error {
	return a.files(ctx).RemoveTransfer(id)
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
func WatchFileDrops(window *application.WebviewWindow) {
	window.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		target := e.Context().DropTargetDetails()
		if files := e.Context().DroppedFiles(); target != nil && len(files) > 0 {
			dispatch(window, "servers:files-dropped", target.ElementID, groupByFolder(files))
		}
	})
}

// PublicIP is the address internet services see this computer's traffic come
// from, asked of an HTTPS service and kept a while. force asks again.
func (a *App) PublicIP(force bool) servers.PublicIP {
	return a.publicIP.Get(context.Background(), force)
}
