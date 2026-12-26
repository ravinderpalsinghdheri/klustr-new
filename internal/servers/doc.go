// Package servers manages Linux and Windows machines over SSH: the saved
// server list, connections, metrics, services, updates, runbooks, shells and
// files.
//
// It is separate from internal/kube: neither package imports the other, and a
// server is never a Kubernetes object. Nothing is installed on a server;
// everything runs as a plain command or over SFTP in an SSH session. Like internal/kube it
// imports nothing from Wails.
//
// Passwords and key passphrases stay in memory for the life of the process.
// They are not logged, written to disk or returned over a binding.
package servers
