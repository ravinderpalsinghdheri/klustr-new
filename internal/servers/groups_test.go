package servers

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func groupsOf(m *Manager) string {
	names := map[string]string{}
	list, _ := m.List()
	for _, s := range list {
		names[s.ID] = s.Name
	}
	out := []string{}
	for _, g := range m.Groups() {
		members := []string{}
		for _, id := range g.ServerIDs {
			members = append(members, names[id])
		}
		out = append(out, g.Name+"="+strings.Join(members, "+"))
	}
	return strings.Join(out, " ")
}

func TestGroupsNeverTouchServers(t *testing.T) {
	dir := t.TempDir()
	m := newManagerAt(dir)
	ids := map[string]string{}
	for _, name := range []string{"web", "db", "ci"} {
		s, err := m.Add(Server{Name: name, Host: name + ".test", User: "me", Auth: AuthPassword, Role: "r", Tags: []string{"eu"}}, "secret-"+name)
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = s.ID
	}
	m.data.LastConnected = map[string]string{ids["web"]: "2026-01-02T03:04:05Z"}
	before, _ := m.List()

	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// want also holds for a restarted app, and for every server.
	want := func(groups string) {
		t.Helper()
		for _, now := range []*Manager{m, newManagerAt(dir)} {
			if got := groupsOf(now); got != groups {
				t.Errorf("groups = %q, want %q", got, groups)
			}
			if list, err := now.List(); err != nil || !reflect.DeepEqual(list, before) {
				t.Errorf("the servers changed: %+v, %v", list, err)
			}
			if now.data.LastConnected[ids["web"]] == "" {
				t.Error("the connection history is gone")
			}
		}
		if m.secret(ids["web"]) != "secret-web" {
			t.Error("the password is gone")
		}
	}

	prod, err := m.SaveGroup(Group{Name: " Production ", Description: "Live", ServerIDs: []string{ids["web"], ids["db"], ids["web"]}})
	must(err)
	empty, err := m.SaveGroup(Group{Name: "Databases"})
	must(err)
	want("Databases= Production=web+db")

	must(m.AddToGroup(empty.ID, []string{ids["db"], ids["ci"]}))
	must(m.AddToGroup(empty.ID, []string{ids["db"]}))
	want("Databases=db+ci Production=web+db")

	must(m.RemoveFromGroup(prod.ID, ids["db"]))
	want("Databases=db+ci Production=web")

	must(m.SetServerGroups(ids["ci"], []string{prod.ID}))
	want("Databases=db Production=web+ci")

	renamed, err := m.SaveGroup(Group{ID: prod.ID, Name: "Live", Description: "New"})
	must(err)
	if renamed.Description != "New" || len(renamed.ServerIDs) != 2 {
		t.Errorf("renamed = %+v", renamed)
	}
	want("Databases=db Live=web+ci")

	for name, err := range map[string]error{
		"an unknown server": m.AddToGroup(prod.ID, []string{ids["db"], "nope"}),
		"an unknown group":  m.SetServerGroups(ids["db"], []string{prod.ID, "nope"}),
		"a deleted group":   m.AddToGroup("nope", []string{ids["db"]}),
	} {
		if err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	for _, name := range []string{"", "databases", "a\nb", strings.Repeat("x", maxNameLen+1)} {
		if _, err := m.SaveGroup(Group{Name: name}); err == nil {
			t.Errorf("the name %q was accepted", name)
		}
	}
	want("Databases=db Live=web+ci")

	must(m.RemoveGroup(prod.ID))
	want("Databases=db")
	must(m.RemoveGroup(empty.ID))
	want("")
}

func TestRemovedServerLeavesItsGroups(t *testing.T) {
	m := newManagerAt(t.TempDir())
	s, err := m.Add(Server{Host: "h", User: "me", Auth: AuthAgent}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.SaveGroup(Group{Name: "G", ServerIDs: []string{s.ID}}); err != nil {
		t.Fatal(err)
	}
	if err := m.Remove(s.ID); err != nil {
		t.Fatal(err)
	}
	if g := m.Groups(); len(g) != 1 || g[0].ServerIDs == nil || len(g[0].ServerIDs) != 0 {
		t.Errorf("groups = %+v", g)
	}
}

func TestGroupsOfAnOlderFile(t *testing.T) {
	dir := t.TempDir()
	old := `{"servers":[{"id":"1","name":"web","host":"a","port":22,"user":"u","auth":"agent","group":"Production","tags":[]},
{"id":"2","name":"db","host":"b","port":22,"user":"u","auth":"agent","group":"production","tags":[]},
{"id":"3","name":"ci","host":"c","port":22,"user":"u","auth":"agent","group":"","tags":[]}],"runbooks":null}`
	if err := os.WriteFile(filepath.Join(dir, "servers.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	m := newManagerAt(dir)
	if got := groupsOf(m); got != "Production=web+db" {
		t.Errorf("groups = %q", got)
	}
	if err := m.RemoveGroup(m.Groups()[0].ID); err != nil {
		t.Fatal(err)
	}
	again := newManagerAt(dir)
	if list, _ := again.List(); groupsOf(again) != "" || len(list) != 3 {
		t.Errorf("after a restart: groups %q, %d servers", groupsOf(again), len(list))
	}
}

func TestGroupDetailsAndMoves(t *testing.T) {
	m := testManager(t)
	ids := []string{}
	for _, name := range []string{"web", "db"} {
		s, err := m.Add(Server{Name: name, Host: name, User: "me", Auth: AuthAgent}, "")
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, s.ID)
	}
	save := func(g Group) Group {
		t.Helper()
		g, err := m.SaveGroup(g)
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	a := save(Group{Name: "A", Environment: " Production ", Icon: "database", ServerIDs: ids})
	b := save(Group{Name: "B", Environment: "Customer demo", ServerIDs: ids[1:]})
	for _, now := range []*Manager{m, newManagerAt(m.dir)} {
		if g := now.Groups(); g[0].Environment != "production" || g[0].Icon != "database" || g[1].Environment != "Customer demo" {
			t.Errorf("%+v", g)
		}
	}
	// Servers are changed only when they are given.
	a.ServerIDs, a.Environment = nil, "staging"
	if a = save(a); len(a.ServerIDs) != 2 || a.Environment != "staging" {
		t.Errorf("%+v", a)
	}
	a.ServerIDs = []string{ids[1], ids[1]}
	if save(a); groupsOf(m) != "A=db B=db" {
		t.Error(groupsOf(m))
	}
	a.ServerIDs = []string{}
	if save(a); groupsOf(m) != "A= B=db" {
		t.Error(groupsOf(m))
	}
	if err := m.MoveToGroup(ids[1], b.ID, a.ID); err != nil || groupsOf(newManagerAt(m.dir)) != "A=db B=" {
		t.Errorf("%v, %s", err, groupsOf(m))
	}
	// Refused as a whole.
	for _, err := range []error{
		m.MoveToGroup(ids[1], a.ID, "gone"),
		m.MoveToGroup("gone", a.ID, b.ID),
		func() error {
			_, err := m.SaveGroup(Group{ID: a.ID, Name: "A", ServerIDs: []string{"gone"}})
			return err
		}(),
		func() error { _, err := m.SaveGroup(Group{ID: a.ID, Name: "A", Icon: "<svg>"}); return err }(),
		func() error {
			_, err := m.SaveGroup(Group{ID: a.ID, Name: "A", Environment: strings.Repeat("x", 33)})
			return err
		}(),
	} {
		if err == nil {
			t.Error("not refused")
		}
	}
	if list, _ := m.List(); groupsOf(m) != "A=db B=" || len(list) != 2 {
		t.Errorf("%s, %+v", groupsOf(m), list)
	}
}
