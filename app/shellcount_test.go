package app

import (
	"reflect"
	"testing"

	"klustr/internal/shell"
)

func TestShellCountFollowsTheSessions(t *testing.T) {
	var told []int
	c := newShellCount(func(n int) { told = append(told, n) })
	state := func(owner uint, id string, s shell.State) { c.state(owner, shell.Info{ID: id, State: s}) }

	state(1, "a", shell.Connecting)
	state(1, "a", shell.Connected)
	state(1, "a", shell.Checking)
	state(1, "a", shell.Connected)
	state(1, "b", shell.Connected)
	state(2, "c", shell.Connected)
	state(1, "a", shell.Lost)
	state(1, "a", shell.Reconnecting)
	state(1, "a", shell.Connected)
	state(1, "a", shell.Disconnected)
	state(1, "a", shell.Failed)
	c.closed("a")
	c.closed("b")
	state(2, "d", shell.Connected)
	c.windowClosed(1)
	c.windowClosed(2)

	if want := []int{1, 2, 3, 2, 3, 2, 1, 2, 0}; !reflect.DeepEqual(told, want) {
		t.Errorf("told %v, want %v", told, want)
	}
	if n := c.count(); n != 0 {
		t.Errorf("count is %d at the end", n)
	}
}
