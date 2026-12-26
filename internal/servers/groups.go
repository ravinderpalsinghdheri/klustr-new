package servers

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Group names a set of saved servers by ID. It never holds a server, so no
// change to a group can change or delete one.
type Group struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	ServerIDs   []string `json:"serverIds"`
}

const maxDescriptionLen = 1024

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

// SaveGroup creates g with its servers, or gives the group with its ID a new
// name and description. The servers of an existing group stay as they are.
func (m *Manager) SaveGroup(g Group) (Group, error) {
	g.Name = strings.TrimSpace(g.Name)
	g.Description = strings.TrimSpace(g.Description)
	switch {
	case g.Name == "":
		return g, errors.New("enter a group name")
	case len(g.Name) > maxNameLen || len(g.Description) > maxDescriptionLen || hasControl(g.Name+g.Description):
		return g, errors.New("a field is too long or holds a control character")
	}
	err := m.changeGroups(func(groups []Group) ([]Group, error) {
		for _, other := range groups {
			if other.ID != g.ID && strings.EqualFold(other.Name, g.Name) {
				return nil, fmt.Errorf("a group named %q already exists", other.Name)
			}
		}
		if g.ID != "" {
			i, err := groupIndex(groups, g.ID)
			if err != nil {
				return nil, err
			}
			g.ServerIDs = groups[i].ServerIDs
			groups[i] = g
			return groups, nil
		}
		chosen := g.ServerIDs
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
