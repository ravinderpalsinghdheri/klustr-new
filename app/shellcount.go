package app

import (
	"sync"

	"klustr/internal/shell"
)

// shellCount knows which Dedicated Shell sessions are connected right now, for
// the status bar of the main window. It only listens to what the sessions tell.
type shellCount struct {
	// tell gets every new count, in order.
	tell func(n int)

	mu sync.Mutex
	// connected holds the window of each connected session.
	connected map[string]uint
}

func newShellCount(tell func(n int)) *shellCount {
	return &shellCount{tell: tell, connected: map[string]uint{}}
}

func (c *shellCount) state(owner uint, info shell.Info) {
	c.change(func() {
		if info.State == shell.Connected || info.State == shell.Checking {
			c.connected[info.ID] = owner
		} else {
			delete(c.connected, info.ID)
		}
	})
}

// closed and windowClosed are for sessions that end without telling a state.
func (c *shellCount) closed(id string) {
	c.change(func() { delete(c.connected, id) })
}

func (c *shellCount) windowClosed(owner uint) {
	c.change(func() {
		for id, o := range c.connected {
			if o == owner {
				delete(c.connected, id)
			}
		}
	})
}

func (c *shellCount) change(apply func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	before := len(c.connected)
	apply()
	if n := len(c.connected); n != before {
		c.tell(n)
	}
}

func (c *shellCount) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.connected)
}
