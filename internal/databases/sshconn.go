package databases

import (
	"net"
	"os"
	"sync"
	"time"
)

// deadlineConn gives a connection through SSH the deadlines the drivers count
// on, which an SSH channel does not have. One that passes ends the connection,
// as a driver would do next anyway. It counts only while reading or writing, so
// that a pooled connection does not end for a deadline long done with.
type deadlineConn struct {
	net.Conn
	read, write deadline
}

func withDeadlines(c net.Conn) net.Conn {
	d := &deadlineConn{Conn: c}
	d.read.expire, d.write.expire = c.Close, c.Close
	return d
}

type deadline struct {
	expire func() error

	mu      sync.Mutex
	at      time.Time
	busy    int
	timer   *time.Timer
	expired bool
}

func (d *deadline) set(t time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.at = t
	d.arm()
}

func (d *deadline) arm() {
	if d.timer != nil {
		d.timer.Stop()
		d.timer = nil
	}
	if d.busy == 0 || d.at.IsZero() {
		return
	}
	at := d.at
	d.timer = time.AfterFunc(time.Until(at), func() {
		d.mu.Lock()
		// It may have been moved while this waited to run.
		late := d.busy > 0 && d.at.Equal(at)
		d.expired = d.expired || late
		d.mu.Unlock()
		if late {
			_ = d.expire()
		}
	})
}

func (d *deadline) run(f func([]byte) (int, error), p []byte) (int, error) {
	d.mu.Lock()
	if d.expired || !d.at.IsZero() && !time.Now().Before(d.at) {
		d.mu.Unlock()
		return 0, os.ErrDeadlineExceeded
	}
	d.busy++
	d.arm()
	d.mu.Unlock()
	n, err := f(p)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.busy--
	d.arm()
	if err != nil && d.expired {
		err = os.ErrDeadlineExceeded
	}
	return n, err
}

func (c *deadlineConn) Read(p []byte) (int, error)  { return c.read.run(c.Conn.Read, p) }
func (c *deadlineConn) Write(p []byte) (int, error) { return c.write.run(c.Conn.Write, p) }

func (c *deadlineConn) SetReadDeadline(t time.Time) error  { c.read.set(t); return nil }
func (c *deadlineConn) SetWriteDeadline(t time.Time) error { c.write.set(t); return nil }
func (c *deadlineConn) SetDeadline(t time.Time) error {
	c.read.set(t)
	c.write.set(t)
	return nil
}
