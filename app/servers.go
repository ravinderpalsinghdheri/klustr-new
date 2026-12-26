package app

import (
	"klustr/internal/kube"
	"klustr/internal/servers"

	"github.com/wailsapp/wails/v3/pkg/application"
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

func (a *App) SetServerSecret(id, secret string) error {
	return a.servers.SetSecret(id, secret)
}

func (a *App) SetServersReadOnly(readOnly bool) {
	a.servers.SetReadOnly(readOnly)
}

func (a *App) CheckServer(id string, retry bool) (servers.Status, error) {
	return a.servers.Check(a.ctx, id, retry)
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
// terminal; the two kinds of session id never collide.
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
	gate.set(id)
	return id, nil
}

func (a *App) SendServerTerminalInput(sessionID, data string) {
	a.servers.TerminalInput(sessionID, data)
}

func (a *App) ResizeServerTerminal(sessionID string, cols, rows int) {
	a.servers.ResizeTerminal(sessionID, clampDim(cols), clampDim(rows))
}

func (a *App) StopServerTerminal(sessionID string) {
	a.servers.StopTerminal(sessionID)
}
