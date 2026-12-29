// Package audit keeps the connection history of the Servers workspace and the
// Dedicated Shell windows: who connected to which server, when, from where,
// for how long, and how each connection ended.
//
// It records only what the SSH code reports as it happens. Nothing is
// inferred: a time that was not seen stays empty, and a session that was still
// open when Nemesis stopped is marked interrupted, without an end time.
//
// Writes go through one goroutine with a bounded queue, so recording never
// blocks a connection or a terminal. When the queue is full or the database
// fails, the entry is dropped and counted; the connection itself carries on.
//
// No secret is ever handed to this package: no password, passphrase, key,
// token or terminal input. It imports nothing from Wails, internal/servers or
// internal/kube.
package audit
