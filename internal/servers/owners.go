package servers

import (
	"bytes"
	"context"
	"io/fs"
	"os/user"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	// ownersTimeout is short because a folder waits for the names.
	ownersTimeout = 5 * time.Second
	// maxOwnerIDs bounds one question; the rest is asked with the next folder.
	maxOwnerIDs = 1000
)

// ownerIDs returns the UID and GID of a listed file, "" where nobody says.
func ownerIDs(info fs.FileInfo) (uid, gid string) {
	if stat, ok := info.Sys().(*sftp.FileStat); ok {
		return strconv.FormatUint(uint64(stat.UID), 10), strconv.FormatUint(uint64(stat.GID), 10)
	}
	return systemOwner(info)
}

// ownerNames are the names of UIDs and GIDs, "" for one that has none.
type ownerNames struct{ users, groups map[string]string }

func newOwnerNames() ownerNames {
	return ownerNames{users: map[string]string{}, groups: map[string]string{}}
}

// unknownIn returns the IDs in entries that were not looked up yet.
func (n ownerNames) unknownIn(entries []FileEntry) ownerNames {
	missing := newOwnerNames()
	add := func(to, known map[string]string, id string) {
		if _, ok := known[id]; !ok && isNumber(id) && len(to) < maxOwnerIDs {
			to[id] = ""
		}
	}
	for _, e := range entries {
		add(missing.users, n.users, e.UID)
		add(missing.groups, n.groups, e.GID)
	}
	return missing
}

func (n ownerNames) fill(entries []FileEntry) {
	for i := range entries {
		e := &entries[i]
		e.Owner, e.Group = n.users[e.UID], n.groups[e.GID]
	}
}

func (n ownerNames) add(found ownerNames) {
	for id, name := range found.users {
		n.users[id] = name
	}
	for id, name := range found.groups {
		n.groups[id] = name
	}
}

// command prints name:ID for the accounts in n that exist.
func (n ownerNames) command() string {
	var s strings.Builder
	for _, t := range []struct {
		table string
		ids   map[string]string
	}{{"passwd", n.users}, {"group", n.groups}} {
		ids := make([]string, 0, len(t.ids))
		for id := range t.ids {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		list := strings.Join(ids, " ")
		s.WriteString("echo klustr:" + t.table + "\n")
		// getent also knows the accounts of a directory such as LDAP.
		s.WriteString("{ getent " + t.table + " " + list + " 2>/dev/null; cat /etc/" + t.table + " 2>/dev/null; } | " +
			`awk -F: -v ids="` + list + `" 'BEGIN { n = split(ids, a, " "); for (i = 1; i <= n; i++) want[a[i]] = 1 } ($3 in want) && !($3 in seen) { seen[$3] = 1; print $1 ":" $3 }'` + "\n")
	}
	return s.String()
}

func (n ownerNames) read(out string) {
	var into map[string]string
	for line := range strings.Lines(strings.ToValidUTF8(out, "\uFFFD")) {
		name, id, _ := strings.Cut(strings.TrimSpace(line), ":")
		if name == "klustr" {
			into = map[string]map[string]string{"passwd": n.users, "group": n.groups}[id]
			continue
		}
		if _, asked := into[id]; asked {
			into[id] = name
		}
	}
}

// nameOwners adds the names to a listing. Without them the IDs are shown, so
// nothing here is an error.
func (m *Manager) nameOwners(ctx context.Context, id string, entries []FileEntry) {
	if id == "" {
		names := newOwnerNames().unknownIn(entries)
		for uid := range names.users {
			if u, err := user.LookupId(uid); err == nil {
				names.users[uid] = u.Username
			}
		}
		for gid := range names.groups {
			if g, err := user.LookupGroupId(gid); err == nil {
				names.groups[gid] = g.Name
			}
		}
		names.fill(entries)
		return
	}
	client, c, err := m.liveClient(id)
	if err != nil {
		return
	}
	// OpenSSH on Windows says 0 for every file.
	if bytes.Contains(client.ServerVersion(), []byte("Windows")) {
		for i := range entries {
			entries[i].UID, entries[i].GID = "", ""
		}
		return
	}
	names := c.ownersOn(client)
	c.ownersMu.Lock()
	missing := names.unknownIn(entries)
	c.ownersMu.Unlock()
	if len(missing.users)+len(missing.groups) > 0 {
		asked, cancel := context.WithTimeout(ctx, ownersTimeout)
		res, err := m.shellAt(asked, id, missing.command(), false, "")
		cancel()
		if err == nil {
			missing.read(res.stdout)
		} else if ctx.Err() != nil || isLost(err) {
			return
		}
	}
	c.ownersMu.Lock()
	defer c.ownersMu.Unlock()
	// A server that did not answer is not asked about these again.
	names.add(missing)
	names.fill(entries)
}

// ownersOn returns the names learned over this connection.
func (c *conn) ownersOn(client *ssh.Client) ownerNames {
	c.ownersMu.Lock()
	defer c.ownersMu.Unlock()
	if c.ownersFrom != client {
		c.owners, c.ownersFrom = newOwnerNames(), client
	}
	return c.owners
}
