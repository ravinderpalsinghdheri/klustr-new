package app

import (
	"path/filepath"
	"reflect"
	"testing"
)

func TestGroupByFolder(t *testing.T) {
	a, b := filepath.Join("x", "a"), filepath.Join("x", "b")
	got := groupByFolder([]string{filepath.Join(a, "1"), filepath.Join(b, "2"), filepath.Join(a, "3")})
	want := []LocalSelection{{Dir: a, Names: []string{"1", "3"}}, {Dir: b, Names: []string{"2"}}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if groupByFolder(nil) == nil {
		t.Error("nothing picked must be an empty list, not nil")
	}
}
