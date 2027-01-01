package servers

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	TaskRunning   = "running"
	TaskSucceeded = "succeeded"
	TaskFailed    = "failed"

	taskTimeout = 2 * time.Hour
	// maxTaskOutput is the tail kept of a task's output, and maxTasks how many
	// tasks are kept, all in memory.
	maxTaskOutput = 64 << 10
	maxTasks      = 50
	taskEmitEvery = 250 * time.Millisecond
)

// Task is work on one server that takes a while: installing updates or
// running a runbook.
type Task struct {
	ID         string `json:"id"`
	ServerID   string `json:"serverId"`
	ServerName string `json:"serverName"`
	Title      string `json:"title"`
	State      string `json:"state"`
	Error      string `json:"error"`
	Output     string `json:"output"`
	// CanCancel is false for updates: stopping a package manager halfway
	// leaves the server half configured.
	CanCancel bool   `json:"canCancel"`
	StartedAt string `json:"startedAt"`
	EndedAt   string `json:"endedAt"`
}

type task struct {
	mu     sync.Mutex
	info   Task
	cancel context.CancelFunc
	timer  *time.Timer
	emit   func(Task)
}

func (t *task) snapshot() Task {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.info
}

func (t *task) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := t.info.Output + string(p)
	if len(out) > maxTaskOutput {
		out = out[len(out)-maxTaskOutput:]
	}
	t.info.Output = out
	if t.timer == nil {
		t.timer = time.AfterFunc(taskEmitEvery, t.flush)
	}
	return len(p), nil
}

func (t *task) flush() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.timer = nil
	if t.info.State == TaskRunning {
		t.emitLocked()
	}
}

// emitLocked reports under the lock, so a late progress report never follows
// the final one.
func (t *task) emitLocked() {
	info := t.info
	info.Output = strings.ToValidUTF8(info.Output, "\uFFFD")
	t.emit(info)
}

func (t *task) finish(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if strings.Contains(t.info.Output, needsSudoMark) {
		t.info.Output = strings.ReplaceAll(t.info.Output, needsSudoMark+"\n", "")
		if err != nil {
			err = errNeedsSudo
		}
	}
	t.info.State, t.info.EndedAt = TaskSucceeded, now()
	if err != nil {
		t.info.State, t.info.Error = TaskFailed, err.Error()
	}
	t.emitLocked()
}

func (m *Manager) SetTaskCallback(cb func(Task)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onTask = cb
}

// Tasks lists this session's tasks, newest first.
func (m *Manager) Tasks() []Task {
	m.mu.Lock()
	tasks := slices.Clone(m.tasks)
	m.mu.Unlock()
	out := make([]Task, 0, len(tasks))
	for _, t := range slices.Backward(tasks) {
		info := t.snapshot()
		info.Output = strings.ToValidUTF8(info.Output, "\uFFFD")
		out = append(out, info)
	}
	return out
}

func (m *Manager) CancelTask(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.tasks {
		if info := t.snapshot(); info.ID == id {
			if !info.CanCancel {
				return errors.New("this task cannot be stopped safely")
			}
			t.cancel()
			return nil
		}
	}
	return errors.New("this task is no longer running")
}

func (m *Manager) start(ctx context.Context, s Server, title string, canCancel bool, build func(string) (string, string, error)) Task {
	ctx, cancel := context.WithTimeout(ctx, taskTimeout)
	t := &task{cancel: cancel, info: Task{
		ID: newID(), ServerID: s.ID, ServerName: s.Name, Title: title,
		State: TaskRunning, CanCancel: canCancel, StartedAt: now(),
	}}
	m.mu.Lock()
	t.emit = m.onTask
	if t.emit == nil {
		t.emit = func(Task) {}
	}
	m.tasks = append(m.tasks, t)
	for i := 0; len(m.tasks) > maxTasks && i < len(m.tasks); {
		if m.tasks[i].snapshot().State == TaskRunning {
			i++
			continue
		}
		m.tasks = slices.Delete(m.tasks, i, i+1)
	}
	m.mu.Unlock()
	info := t.snapshot()
	go func() {
		defer cancel()
		exit, err := m.stream(ctx, s, build, t, t)
		switch {
		case errors.Is(err, context.Canceled):
			err = errors.New("stopped")
		case err == nil && exit != 0:
			err = result{exit: exit}.problem()
		}
		// Updates and runbooks change what was read before.
		m.conn(s.ID).expire()
		t.finish(err)
	}()
	return info
}

// busy reports a task that still needs the connection to a server.
func (m *Manager) busy(serverID string) bool {
	return m.transferring(serverID) ||
		slices.ContainsFunc(m.Tasks(), func(t Task) bool { return t.ServerID == serverID && t.State == TaskRunning })
}

// running reports a task that must not run twice at once on a server.
func (m *Manager) running(serverID, title string) bool {
	return slices.ContainsFunc(m.Tasks(), func(t Task) bool {
		return t.ServerID == serverID && t.Title == title && t.State == TaskRunning
	})
}

const installTitle = "Install updates"

func (m *Manager) InstallUpdates(ctx context.Context, id string) (Task, error) {
	s, err := m.writable(id)
	if err != nil {
		return Task{}, err
	}
	if m.running(id, installTitle) {
		return Task{}, errors.New("updates are already being installed on " + s.Name)
	}
	if platform, ok := m.livePlatform(id); ok && platform == platformWindows {
		return Task{}, errors.New("Windows does not allow installing updates over SSH; use Windows Update on the server")
	}
	sc := scripts{linux: survivesDisconnect(installUpdates)}
	return m.start(ctx, s, installTitle, false, sc.elevated(s, m.secret(id))), nil
}

// RunRunbook starts a runbook on each server.
func (m *Manager) RunRunbook(ctx context.Context, runbookID string, serverIDs []string) ([]Task, error) {
	i := -1
	runbooks := m.Runbooks()
	if i = slices.IndexFunc(runbooks, func(r Runbook) bool { return r.ID == runbookID }); i < 0 {
		return []Task{}, errors.New("this runbook no longer exists")
	}
	r := runbooks[i]
	targets := make([]Server, 0, len(serverIDs))
	for _, id := range serverIDs {
		s, err := m.writable(id)
		if err != nil {
			return []Task{}, err
		}
		targets = append(targets, s)
	}
	sc := scripts{linux: runbookScript(r.Script), windows: r.Script + "\n"}
	tasks := []Task{}
	for _, s := range targets {
		build := sc.build
		if r.Elevated {
			build = sc.elevated(s, m.secret(s.ID))
		}
		tasks = append(tasks, m.start(ctx, s, r.Name, true, build))
	}
	return tasks, nil
}

func runbookScript(script string) string {
	q := shellQuote(script)
	return "S=" + q + "\nif command -v bash >/dev/null 2>&1; then exec bash -c \"$S\"; else exec sh -c \"$S\"; fi"
}
