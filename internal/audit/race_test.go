//go:build race

package audit

// The race detector slows SQLite many times over, so timings mean nothing.
const raceEnabled = true
