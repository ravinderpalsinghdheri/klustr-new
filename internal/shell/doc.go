// Package shell runs the SSH sessions of the Dedicated Shell windows. It is
// apart from the Servers workspace: every session dials a connection of its
// own, watches it and reconnects it, and shares nothing with servers.Manager
// but the way to sign in (servers.Dial). It imports nothing from Wails.
package shell
