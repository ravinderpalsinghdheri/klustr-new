package kube

import (
	"context"
	"testing"
)

// stopForContext must cancel (and drop) only the sessions bound to the given
// context, so disconnecting one context can't tear down another's log streams.
// exec/terminal managers share this exact pattern.
func TestLogStopForContext(t *testing.T) {
	mgr := newLogSessionManager()
	ctxA, cancelA := context.WithCancel(context.Background())
	ctxB, cancelB := context.WithCancel(context.Background())
	mgr.sessions["a"] = &logSession{id: "a", context: "ctx-a", cancel: cancelA}
	mgr.sessions["b"] = &logSession{id: "b", context: "ctx-b", cancel: cancelB}

	mgr.stopForContext("ctx-a")

	if ctxA.Err() == nil {
		t.Error("ctx-a session should have been cancelled")
	}
	if ctxB.Err() != nil {
		t.Error("ctx-b session must not be cancelled")
	}
	if _, ok := mgr.sessions["a"]; ok {
		t.Error("ctx-a session should have been removed")
	}
	if _, ok := mgr.sessions["b"]; !ok {
		t.Error("ctx-b session must remain")
	}
	cancelB()
}

func TestNormalizeLogTimestamp(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"utc nanoseconds", "2026-05-16T17:50:33.123456789Z hello world", "2026-05-16T17:50:33.123Z hello world"},
		{"node time zone", "2026-05-16T19:50:33.123456789+02:00 hello", "2026-05-16T17:50:33.123Z hello"},
		{"no fraction", "2026-05-16T17:50:33Z hello", "2026-05-16T17:50:33.000Z hello"},
		{"keeps indentation", "2026-05-16T17:50:33.1Z   at main.go", "2026-05-16T17:50:33.100Z   at main.go"},
		{"empty message", "2026-05-16T17:50:33.1Z ", "2026-05-16T17:50:33.100Z "},
		{"no timestamp", "unable to retrieve container logs", "unable to retrieve container logs"},
		{"empty line", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := normalizeLogTimestamp(tt.in); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
