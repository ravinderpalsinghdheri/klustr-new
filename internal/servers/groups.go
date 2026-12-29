package servers

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"klustr/internal/audit"
)

// Group names a set of saved servers by ID. It never holds a server, so no
// change to a group can change or delete one.
type Group struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	ServerIDs   []string `json:"serverIds"`
	// Environment is one of groupEnvironments, a name of the user's own, or ""
	// when none was chosen.
	Environment string `json:"environment"`
	// Icon is one of groupIcons, or "" for the usual one.
	Icon string `json:"icon"`
}

const (
	maxDescriptionLen = 1024
	maxEnvironmentLen = 32
)

var (
	groupEnvironments = []string{audit.EnvProduction, audit.EnvStaging, audit.EnvDevelopment, audit.EnvTesting}
	groupIcons        = []string{"", "server", "database", "globe", "box", "cloud"}
)

func (g Group) clone() Group {
	g.ServerIDs = append([]string{}, g.ServerIDs...)
	return g
}

// legacyGroups reads the groups of a file from before they had a list of their
// own, when each server held the name of its one group.
func legacyGroups(raw []byte) []Group {
	var old struct {
		Servers []struct {
			ID    string `json:"id"`
			Group string `json:"group"`
		} `json:"servers"`
	}
	if json.Unmarshal(raw, &old) != nil {
		return nil
	}
	groups := []Group{}
	for _, s := range old.Servers {
		name := strings.TrimSpace(s.Group)
		if name == "" {
			continue
		}
		i := slices.IndexFunc(groups, func(g Group) bool { return strings.EqualFold(g.Name, name) })
		if i < 0 {
			i = len(groups)
			groups = append(groups, Group{ID: newID(), Name: name})
		}
		groups[i].ServerIDs = append(groups[i].ServerIDs, s.ID)
	}
	return groups
}

// Groups lists the groups by name.
func (m *Manager) Groups() []Group {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Group{}
	for _, g := range m.data.Groups {
		out = append(out, g.clone())
	}
	slices.SortFunc(out, func(a, b Group) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	return out
}

// changeGroups saves what change makes of a copy of the groups: all of it, or
// nothing when it fails.
func (m *Manager) changeGroups(change func(groups []Group) ([]Group, error)) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	groups := []Group{}
	for _, g := range m.data.Groups {
		groups = append(groups, g.clone())
	}
	groups, err := change(groups)
	if err != nil {
		return err
	}
	next := m.data
	next.Groups = groups
	return m.saveLocked(next)
}

func groupIndex(groups []Group, id string) (int, error) {
	i := slices.IndexFunc(groups, func(g Group) bool { return g.ID == id })
	if i < 0 {
		return i, errors.New("this group no longer exists")
	}
	return i, nil
}

// joinLocked adds servers to g, each once.
func (m *Manager) joinLocked(g *Group, serverIDs []string) error {
	for _, id := range serverIDs {
		if !slices.ContainsFunc(m.data.Servers, func(s Server) bool { return s.ID == id }) {
			return errors.New("a chosen server is no longer in the list")
		}
		if !slices.Contains(g.ServerIDs, id) {
			g.ServerIDs = append(g.ServerIDs, id)
		}
	}
	return nil
}

// SaveGroup creates g, or replaces the group with its ID, which keeps its
// servers when g has nil for them.
func (m *Manager) SaveGroup(g Group) (Group, error) {
	g.Name = strings.TrimSpace(g.Name)
	g.Description = strings.TrimSpace(g.Description)
	g.Environment = strings.TrimSpace(g.Environment)
	if known := strings.ToLower(g.Environment); slices.Contains(groupEnvironments, known) {
		g.Environment = known
	}
	switch {
	case g.Name == "":
		return g, errors.New("enter a group name")
	case len(g.Name) > maxNameLen || len(g.Description) > maxDescriptionLen || len(g.Environment) > maxEnvironmentLen || hasControl(g.Name+g.Description+g.Environment):
		return g, errors.New("a field is too long or holds a control character")
	case !slices.Contains(groupIcons, g.Icon):
		return g, errors.New("unknown group icon")
	}
	err := m.changeGroups(func(groups []Group) ([]Group, error) {
		for _, other := range groups {
			if other.ID != g.ID && strings.EqualFold(other.Name, g.Name) {
				return nil, fmt.Errorf("a group named %q already exists", other.Name)
			}
		}
		chosen := g.ServerIDs
		if g.ID != "" {
			i, err := groupIndex(groups, g.ID)
			if err != nil {
				return nil, err
			}
			if chosen == nil {
				chosen = groups[i].ServerIDs
			}
			g.ServerIDs = []string{}
			err = m.joinLocked(&g, chosen)
			groups[i] = g
			return groups, err
		}
		g.ID, g.ServerIDs = newID(), []string{}
		if err := m.joinLocked(&g, chosen); err != nil {
			return nil, err
		}
		return append(groups, g), nil
	})
	return g.clone(), err
}

func (m *Manager) AddToGroup(groupID string, serverIDs []string) error {
	return m.changeGroups(func(groups []Group) ([]Group, error) {
		i, err := groupIndex(groups, groupID)
		if err != nil {
			return nil, err
		}
		return groups, m.joinLocked(&groups[i], serverIDs)
	})
}

// RemoveFromGroup ends the membership only; the server stays in the list.
func (m *Manager) RemoveFromGroup(groupID, serverID string) error {
	return m.changeGroups(func(groups []Group) ([]Group, error) {
		i, err := groupIndex(groups, groupID)
		if err != nil {
			return nil, err
		}
		groups[i].ServerIDs = slices.DeleteFunc(groups[i].ServerIDs, func(id string) bool { return id == serverID })
		return groups, nil
	})
}

// MoveToGroup takes a server out of one group and into another, in one save.
func (m *Manager) MoveToGroup(serverID, fromID, toID string) error {
	return m.changeGroups(func(groups []Group) ([]Group, error) {
		from, err := groupIndex(groups, fromID)
		if err != nil {
			return nil, err
		}
		to, err := groupIndex(groups, toID)
		if err != nil {
			return nil, err
		}
		groups[from].ServerIDs = slices.DeleteFunc(groups[from].ServerIDs, func(id string) bool { return id == serverID })
		return groups, m.joinLocked(&groups[to], []string{serverID})
	})
}

// SetServerGroups makes a server a member of exactly these groups.
func (m *Manager) SetServerGroups(serverID string, groupIDs []string) error {
	return m.changeGroups(func(groups []Group) ([]Group, error) {
		for _, id := range groupIDs {
			if _, err := groupIndex(groups, id); err != nil {
				return nil, err
			}
		}
		for i := range groups {
			g := &groups[i]
			if !slices.Contains(groupIDs, g.ID) {
				g.ServerIDs = slices.DeleteFunc(g.ServerIDs, func(id string) bool { return id == serverID })
			} else if err := m.joinLocked(g, []string{serverID}); err != nil {
				return nil, err
			}
		}
		return groups, nil
	})
}

// RemoveGroup deletes a group and its memberships. Its servers stay in the list.
func (m *Manager) RemoveGroup(id string) error {
	return m.changeGroups(func(groups []Group) ([]Group, error) {
		return slices.DeleteFunc(groups, func(g Group) bool { return g.ID == id }), nil
	})
}
