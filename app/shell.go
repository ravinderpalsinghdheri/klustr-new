package app

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"

	"klustr/internal/audit"
	"klustr/internal/kube"
	"klustr/internal/servers"
	"klustr/internal/shell"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// DedicatedShell is the service behind the Dedicated Shell windows. It is apart
// from App: its sessions are its own, and what they print goes to the window
// that opened them and to no other.
type DedicatedShell struct {
	ctx      context.Context
	saved    *servers.Manager
	sessions *shell.Manager
	url      string
	active   *shellCount

	mu      sync.Mutex
	windows map[uint]*application.WebviewWindow
}

// NewDedicatedShell takes the page its windows show. App only lends the list of
// saved servers.
func NewDedicatedShell(a *App, url string) *DedicatedShell {
	d := &DedicatedShell{saved: a.servers, url: url, windows: map[uint]*application.WebviewWindow{}}
	d.active = newShellCount(func(n int) { a.emit("shell:active", n) })
	d.sessions = shell.NewManager(shell.Events{
		State: func(owner uint, info shell.Info) {
			d.emit(owner, "shell:state", info)
			d.active.state(owner, info)
		},
		Output: func(owner uint, id string) io.WriteCloser {
			return kube.NewStreamCoalescer(func(data string) { d.emit(owner, "shell:out:"+id, data) })
		},
	})
	d.sessions.SetLogin(a.servers.SavedLogin)
	a.keyRemoved = d.sessions.KeyRemoved
	d.sessions.SetRecorder(a.history, func(s servers.Server, by string, at time.Time) audit.Start {
		return a.servers.AuditStart(s, audit.TypeDedicated, by, at)
	})
	return d
}

func (d *DedicatedShell) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	d.ctx = ctx
	return nil
}

func (d *DedicatedShell) ServiceShutdown() error {
	d.sessions.Shutdown()
	return nil
}

// emit reaches one window, unlike App.emit.
func (d *DedicatedShell) emit(owner uint, name string, data any) {
	d.mu.Lock()
	window := d.windows[owner]
	d.mu.Unlock()
	if window != nil {
		window.DispatchWailsEvent(&application.CustomEvent{Name: name, Data: []any{eventArg(data)}})
	}
}

// OpenWindow opens another Dedicated Shell window.
func (d *DedicatedShell) OpenWindow() {
	window := application.Get().Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Nemesis - Dedicated Shell",
		URL:       d.url,
		Width:     1000,
		Height:    680,
		MinWidth:  560,
		MinHeight: 320,
		// Esc belongs to the shell.
		Mac: application.MacWindow{DisableEscapeExitsFullscreen: true},
	})
	id := window.ID()
	d.mu.Lock()
	d.windows[id] = window
	d.mu.Unlock()
	window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if n := d.sessions.ActiveCount(id); n > 0 {
			e.Cancel()
			d.emit(id, "shell:confirm-close", n)
		}
	})
	window.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		d.mu.Lock()
		delete(d.windows, id)
		d.mu.Unlock()
		d.sessions.CloseAll(id)
		d.active.windowClosed(id)
	})
}

// CountActiveSessions is how many sessions of all Dedicated Shell windows are
// connected. Later counts arrive as shell:active events.
func (d *DedicatedShell) CountActiveSessions() int { return d.active.count() }

// ReleaseWithMainWindow ends what the main window started when it is closed
// while a Dedicated Shell or FTP/SFTP window keeps the application running. Quitting used
// to do that. It is no method, so that it does not become a binding.
func ReleaseWithMainWindow(a *App, d *DedicatedShell, c *TransferCenter, main *application.WebviewWindow) {
	main.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		d.mu.Lock()
		n := len(d.windows)
		d.mu.Unlock()
		if n > 0 || c.IsOpen() {
			_ = a.ServiceShutdown()
		}
	})
}

// caller is the Dedicated Shell window a call came from. Sessions answer to the
// window that opened them only.
func (d *DedicatedShell) caller(ctx context.Context) (*application.WebviewWindow, error) {
	if window, ok := ctx.Value(application.WindowKey).(application.Window); ok {
		d.mu.Lock()
		defer d.mu.Unlock()
		if own := d.windows[window.ID()]; own != nil {
			return own, nil
		}
	}
	return nil, errors.New("only a Dedicated Shell window can do this")
}

// StartWindow is the first call of a page. A page that was loaded again has lost
// its tabs, so their sessions end.
func (d *DedicatedShell) StartWindow(ctx context.Context) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	d.sessions.CloseAll(window.ID())
	return nil
}

// CloseWindow closes the calling window and its sessions, without asking.
func (d *DedicatedShell) CloseWindow(ctx context.Context) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	d.sessions.CloseAll(window.ID())
	window.Close()
	return nil
}

func (d *DedicatedShell) ToggleFullscreen(ctx context.Context) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	window.ToggleFullscreen()
	return nil
}

func (d *DedicatedShell) ListSavedServers() ([]servers.Server, error) {
	return d.saved.List()
}

// OpenSession adds a session for a server typed in by hand, which is saved
// nowhere. secret is its password or key passphrase; it stays in memory.
func (d *DedicatedShell) OpenSession(ctx context.Context, server servers.Server, secret string, autoReconnect bool) (shell.Info, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return shell.Info{}, err
	}
	return d.sessions.Open(window.ID(), server, secret, autoReconnect)
}

// OpenSavedSession adds a session for a server of the Servers workspace. The
// session gets a copy of how to sign in and a connection of its own.
func (d *DedicatedShell) OpenSavedSession(ctx context.Context, serverID string, autoReconnect bool) (shell.Info, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return shell.Info{}, err
	}
	server, secret, err := d.saved.SavedLogin(serverID)
	if err != nil {
		return shell.Info{}, err
	}
	if server.NeedsSignIn() {
		return shell.Info{}, servers.ErrNoKey
	}
	return d.sessions.Open(window.ID(), server, secret, autoReconnect)
}

// ConnectSession connects a session, or connects it anew. It returns at once;
// how it goes arrives as shell:state events.
func (d *DedicatedShell) ConnectSession(ctx context.Context, id string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	// Not ctx, which ends with this call.
	return d.sessions.Connect(d.ctx, window.ID(), id)
}

func (d *DedicatedShell) DisconnectSession(ctx context.Context, id string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	return d.sessions.Disconnect(window.ID(), id)
}

func (d *DedicatedShell) CloseSession(ctx context.Context, id string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	d.sessions.Close(window.ID(), id)
	d.active.closed(id)
	return nil
}

func (d *DedicatedShell) SendInput(ctx context.Context, id, data string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	d.sessions.Input(window.ID(), id, data)
	return nil
}

func (d *DedicatedShell) ResizeSession(ctx context.Context, id string, cols, rows int) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	d.sessions.Resize(window.ID(), id, clampDim(cols), clampDim(rows))
	return nil
}

func (d *DedicatedShell) SetSessionSecret(ctx context.Context, id, secret string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	return d.sessions.SetSecret(window.ID(), id, secret)
}

func (d *DedicatedShell) TrustSessionHostKey(ctx context.Context, id, fingerprint string) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	return d.sessions.TrustHostKey(window.ID(), id, fingerprint)
}

func (d *DedicatedShell) SetSessionAutoReconnect(ctx context.Context, id string, on bool) error {
	window, err := d.caller(ctx)
	if err != nil {
		return err
	}
	return d.sessions.SetAutoReconnect(window.ID(), id, on)
}
