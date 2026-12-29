package app

import (
	"context"
	"errors"
	"sync"

	"klustr/internal/servers"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// TransferCenter is the service behind the Dedicated FTP/SFTP window. There is
// one such window. Its page makes the same file calls as the main window, and
// App.files answers them with the connections and transfers of this window.
type TransferCenter struct {
	app *App
	url string

	mu      sync.Mutex
	window  *application.WebviewWindow
	files   *servers.Manager
	closing bool
	// wanted is the server the page still has to show.
	wanted string
}

func NewTransferCenter(a *App, url string) *TransferCenter {
	a.center = &TransferCenter{app: a, url: url}
	return a.center
}

func (c *TransferCenter) ServiceShutdown() error {
	c.release()
	return nil
}

// PendingWork is what closing the window would end.
type PendingWork struct {
	Transfers int `json:"transfers"`
	Edits     int `json:"edits"`
}

// OpenServer opens the window with a server in it, or shows the server in the
// open one. What is connected or running there stays.
func (c *TransferCenter) OpenServer(serverID string) {
	c.mu.Lock()
	c.wanted = serverID
	c.mu.Unlock()
	c.OpenWindow()
	c.mu.Lock()
	window := c.window
	c.mu.Unlock()
	if window != nil {
		dispatch(window, "transfers:show-server")
	}
}

// TakeWanted returns the server to show, once. A page that is only starting
// misses the event, so it also asks when it is ready.
func (c *TransferCenter) TakeWanted() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	id := c.wanted
	c.wanted = ""
	return id
}

// OpenWindow opens the window, or brings the open one to the front.
func (c *TransferCenter) OpenWindow() {
	c.mu.Lock()
	if window := c.window; window != nil {
		c.mu.Unlock()
		window.UnMinimise()
		window.Focus()
		return
	}
	window := application.Get().Window.NewWithOptions(application.WebviewWindowOptions{
		Title:          "Nemesis - Dedicated FTP/SFTP",
		URL:            c.url,
		Width:          1280,
		Height:         800,
		MinWidth:       820,
		MinHeight:      480,
		EnableFileDrop: true,
		Mac:            application.MacWindow{DisableEscapeExitsFullscreen: true},
	})
	files := c.app.servers.Sibling()
	c.window, c.files, c.closing = window, files, false
	c.mu.Unlock()

	files.SetTransferCallback(func(t servers.Transfer) { dispatch(window, "servers:transfer", t) })
	files.SetFileLinkCallback(func(l servers.FileLink) { dispatch(window, "servers:files-link", l) })
	files.SetEditCallback(func(e servers.Edit) { dispatch(window, "servers:edit", e) })
	WatchFileDrops(window)
	window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		c.mu.Lock()
		sure := c.closing
		c.mu.Unlock()
		if sure {
			return
		}
		if work := (PendingWork{files.ActiveTransfers(), files.PendingEdits()}); work != (PendingWork{}) {
			e.Cancel()
			dispatch(window, "transfers:confirm-close", work)
		}
	})
	window.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) { c.release() })
	c.app.emit("transfers:window", true)
}

// release ends what the window started, once.
func (c *TransferCenter) release() {
	c.mu.Lock()
	files := c.files
	c.window, c.files = nil, nil
	c.mu.Unlock()
	if files == nil {
		return
	}
	files.Shutdown()
	if c.app.ctx.Err() == nil {
		c.app.emit("transfers:window", false)
		// What could not be uploaded is listed in the main window.
		go c.app.servers.AdoptEdits()
	}
}

func (c *TransferCenter) IsOpen() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.window != nil
}

// SetTransfersAtOnce says how many transfers of this window run at a time.
func (c *TransferCenter) SetTransfersAtOnce(ctx context.Context, n int) error {
	files := c.of(ctx)
	if files == nil {
		return errors.New("only the Dedicated FTP/SFTP window can do this")
	}
	files.SetTransfersAtOnce(n)
	return nil
}

// of returns the connections of the window when the call came from its page.
func (c *TransferCenter) of(ctx context.Context) *servers.Manager {
	c.mu.Lock()
	defer c.mu.Unlock()
	window, ok := ctx.Value(application.WindowKey).(application.Window)
	if !ok || c.window == nil || window.ID() != c.window.ID() {
		return nil
	}
	return c.files
}

// close closes the window without asking.
func (c *TransferCenter) close() {
	c.mu.Lock()
	c.closing = true
	window := c.window
	c.mu.Unlock()
	if window != nil {
		window.Close()
	}
}

// files are the connections, transfers and edits of the window a call came from.
func (a *App) files(ctx context.Context) *servers.Manager {
	if a.center != nil {
		if own := a.center.of(ctx); own != nil {
			return own
		}
	}
	return a.servers
}

// dispatch reaches one window, unlike App.emit.
func dispatch(window *application.WebviewWindow, name string, data ...any) {
	args := make([]any, len(data))
	for i, d := range data {
		args[i] = eventArg(d)
	}
	window.DispatchWailsEvent(&application.CustomEvent{Name: name, Data: args})
}

// toMain reports on the connections of the main window, which the Dedicated
// FTP/SFTP window must not take for its own.
func (a *App) toMain(name string, data any) {
	if a.main != nil {
		dispatch(a.main, name, data)
	}
}
