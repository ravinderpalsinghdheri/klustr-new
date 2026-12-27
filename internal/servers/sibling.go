package servers

import (
	"context"
	"slices"
	"sync"
)

// Sibling returns a Manager for a window of its own. It shares the saved servers,
// their secrets, the known host keys and read-only mode with m; its connections,
// transfers and edits are its own, so ending one side never touches the other.
// Shutdown ends it.
func (m *Manager) Sibling() *Manager {
	s := newManagerAt("")
	s.base, s.dir, s.loadErr = m, m.dir, nil
	s.history, s.editsDir = m.history, m.editsDir
	s.keepAlive, s.linkRetry, s.editEvery = m.keepAlive, m.linkRetry, m.editEvery
	s.sums = &summer{shells: map[sumClient]*sumShell{}}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.siblings = append(m.siblings, s)
	return s
}

// leave takes s off the list of the Manager it came from.
func (m *Manager) leave() {
	if m.base == nil {
		return
	}
	m.base.mu.Lock()
	defer m.base.mu.Unlock()
	m.base.siblings = slices.DeleteFunc(m.base.siblings, func(o *Manager) bool { return o == m })
}

func (m *Manager) allSiblings() []*Manager {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.siblings)
}

// ActiveTransfers counts what would be lost by quitting: paused ones too.
func (m *Manager) ActiveTransfers() int {
	n := 0
	for _, t := range m.allTransfers() {
		if t.active() || t.snapshot().State == TransferPaused {
			n++
		}
	}
	return n
}

// gate lets a number of callers through at a time, in the order they came. The
// number may change while some wait.
type gate struct {
	mu      sync.Mutex
	limit   int
	inside  int
	waiting []chan struct{}
}

func newGate(limit int) *gate { return &gate{limit: limit} }

func (g *gate) enter(ctx context.Context) error {
	turn := make(chan struct{})
	g.mu.Lock()
	g.waiting = append(g.waiting, turn)
	g.admitLocked()
	g.mu.Unlock()
	select {
	case <-turn:
		if ctx.Err() != nil {
			g.leave()
			return ctx.Err()
		}
		return nil
	case <-ctx.Done():
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if i := slices.Index(g.waiting, turn); i >= 0 {
		g.waiting = slices.Delete(g.waiting, i, i+1)
	} else {
		// Let in at the same moment.
		g.inside--
		g.admitLocked()
	}
	return ctx.Err()
}

func (g *gate) leave() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.inside--
	g.admitLocked()
}

func (g *gate) admitLocked() {
	for len(g.waiting) > 0 && g.inside < g.limit {
		close(g.waiting[0])
		g.waiting = g.waiting[1:]
		g.inside++
	}
}

func (g *gate) set(limit int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.limit = limit
	g.admitLocked()
}

// maxTransfersAtOnce leaves room for browsing among the ten channels a server
// usually allows on one connection.
const maxTransfersAtOnce = 6

// SetTransfersAtOnce says how many transfers run at a time. Those already
// running go on.
func (m *Manager) SetTransfersAtOnce(n int) {
	m.transferSlots.set(min(max(n, 1), maxTransfersAtOnce))
}
