package servers

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestActionsRunElevated(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	if err := m.ServiceAction(t.Context(), id, "nginx", "restart"); err != nil {
		t.Fatal(err)
	}
	if err := m.Power(t.Context(), id, true); err != nil {
		t.Fatal(err)
	}
	has(t, ts.calls(), "systemctl restart nginx.service")
	has(t, ts.calls(), "systemctl reboot")
	if os.Getuid() != 0 {
		has(t, ts.calls(), "sudo -n sh -c")
	}
	if strings.Contains(ts.calls(), "poweroff") {
		t.Error("a restart shut the server down")
	}
}

func TestSudoWithPassword(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root needs no sudo")
	}
	ts := newTestServer(t)
	// Like sudo without NOPASSWD: -n fails, -S reads one line from stdin.
	ts.stub(t, "sudo", `[ "$1" = -n ] && exit 1
read -r pw; [ "$pw" = s3cret ] || { echo "wrong password" >&2; exit 1; }
shift 3; exec "$@"`)
	m, id := connected(t, ts)
	if err := m.ServiceAction(t.Context(), id, "nginx", "stop"); err != nil {
		t.Fatal(err)
	}
	has(t, ts.calls(), "systemctl stop nginx.service")
	if strings.Contains(ts.calls(), "s3cret") {
		t.Error("the password was passed as an argument")
	}

	path, public := writeKey(t, "")
	ts.key = public
	s := addServer(t, m, ts, Server{Name: "by key", User: "other", Auth: AuthKey, KeyPath: path}, "")
	if err := m.ServiceAction(t.Context(), s.ID, "nginx", "stop"); !errors.Is(err, errNeedsSudo) {
		t.Errorf("err = %v, want the sudo explanation", err)
	}
}

func TestReadOnlyRefusesEveryChange(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	book, err := m.SaveRunbook(Runbook{Name: "x", Script: "touch $HOME/ran"})
	if err != nil {
		t.Fatal(err)
	}
	m.SetReadOnly(true)
	ctx := t.Context()
	calls := map[string]func() error{
		"service":  func() error { return m.ServiceAction(ctx, id, "nginx", "stop") },
		"reboot":   func() error { return m.Power(ctx, id, true) },
		"shutdown": func() error { return m.Power(ctx, id, false) },
		"updates":  func() error { _, err := m.InstallUpdates(ctx, id); return err },
		"runbook":  func() error { _, err := m.RunRunbook(ctx, book.ID, []string{id}); return err },
		"key":      func() error { return m.InstallKey(ctx, id, "SHA256:x") },
		"terminal": func() error { _, err := m.OpenTerminal(ctx, id, 80, 24, &syncBuffer{}, func(error) {}); return err },
	}
	for name, call := range calls {
		if err := call(); !errors.Is(err, errReadOnly) {
			t.Errorf("%s: err = %v, want read-only", name, err)
		}
	}
	if got := ts.calls(); got != "" {
		t.Errorf("read-only mode still ran %q", got)
	}
}

func waitTask(t *testing.T, m *Manager, id string) Task {
	t.Helper()
	for range 500 {
		for _, task := range m.Tasks() {
			if task.ID == id && task.State != TaskRunning {
				return task
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the task did not finish")
	return Task{}
}

func TestInstallUpdatesAndRunbooks(t *testing.T) {
	ts := newTestServer(t)
	ts.stub(t, "apt-get", `echo "apt says $*"`)
	m, id := connected(t, ts)
	done := make(chan Task, 100)
	m.SetTaskCallback(func(task Task) {
		if task.State != TaskRunning {
			done <- task
		}
	})
	task, err := m.InstallUpdates(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.InstallUpdates(t.Context(), id); err == nil {
		t.Error("two installs ran at once")
	}
	if err := m.CancelTask(task.ID); err == nil {
		t.Error("an install could be stopped halfway")
	}
	task = waitTask(t, m, task.ID)
	if task.State != TaskSucceeded {
		t.Errorf("task = %+v", task)
	}
	has(t, task.Output, "upgrade")
	if got := <-done; got.ID != task.ID {
		t.Errorf("event for %+v", got)
	}

	book, err := m.SaveRunbook(Runbook{Name: "quotes", Script: "echo \"it's $((1+1))\"\nexit 4"})
	if err != nil {
		t.Fatal(err)
	}
	tasks, err := m.RunRunbook(t.Context(), book.ID, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	task = waitTask(t, m, tasks[0].ID)
	has(t, task.Output, "it's 2")
	if task.State != TaskFailed || !strings.Contains(task.Error, "4") {
		t.Errorf("task = %+v, want exit code 4", task)
	}

	book, _ = m.SaveRunbook(Runbook{Name: "long", Script: "echo begin; sleep 60"})
	tasks, _ = m.RunRunbook(t.Context(), book.ID, []string{id})
	time.Sleep(200 * time.Millisecond)
	if err := m.CancelTask(tasks[0].ID); err != nil {
		t.Fatal(err)
	}
	if task = waitTask(t, m, tasks[0].ID); task.State != TaskFailed || task.Error != "stopped" {
		t.Errorf("task = %+v, want stopped", task)
	}
}

func TestInstallKey(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	dir := filepath.Join(os.Getenv("HOME"), ".ssh")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path, public := writeKey(t, "")
	raw, _ := os.ReadFile(path)
	line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(public))) + " me@laptop"
	for name, content := range map[string][]byte{"id_test": raw, "id_test.pub": []byte(line + "\n")} {
		if err := os.WriteFile(filepath.Join(dir, name), content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	keys := m.LocalKeys()
	if len(keys) != 1 || keys[0].PublicKey != line || keys[0].Path != filepath.Join(dir, "id_test") {
		t.Fatalf("keys = %+v", keys)
	}
	authorized := filepath.Join(ts.home, ".ssh", "authorized_keys")
	if err := os.MkdirAll(filepath.Dir(authorized), 0o700); err != nil {
		t.Fatal(err)
	}
	// No newline at the end: the new key must not join the last one.
	if err := os.WriteFile(authorized, []byte("ssh-rsa AAAA other"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := m.InstallKey(t.Context(), id, keys[0].Fingerprint); err != nil {
			t.Fatal(err)
		}
	}
	got, _ := os.ReadFile(authorized)
	if want := "ssh-rsa AAAA other\n" + line + "\n"; string(got) != want {
		t.Errorf("authorized_keys = %q, want %q", got, want)
	}
}

func TestServiceNamesCannotInject(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	for _, name := range []string{"", "-H evil", "a;b", "a'b", "a\nb", "$(id)`"} {
		if err := m.ServiceAction(t.Context(), id, name, "stop"); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	if err := m.ServiceAction(t.Context(), id, "nginx", "mask"); err == nil {
		t.Error("accepted an unknown action")
	}
}
