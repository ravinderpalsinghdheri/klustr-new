// Package databases monitors PostgreSQL, MySQL, MariaDB, ClickHouse, Redis and MongoDB.
//
// Every saved database has a collector of its own with its own connection, so
// one that hangs holds up no other. It works without internal/kube and without
// the connections of internal/servers: a route through a cluster or an SSH
// server is handed in as a function or opened as a servers.Link. Like its
// neighbors it imports nothing from Wails.
//
// Everything sent to a database only reads. A figure that is not available is
// left out of Status.Metrics, with the reason in Status.Notes; it is never
// guessed. Passwords go to the system keyring, or stay in memory without one.
package databases
