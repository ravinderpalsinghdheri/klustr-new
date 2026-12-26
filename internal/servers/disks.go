package servers

import (
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Disk is one mounted filesystem.
type Disk struct {
	Mount  string `json:"mount"`
	Device string `json:"device"`
	FSType string `json:"fsType"`
	// Network is storage of another machine, which others may count as well.
	Network    bool  `json:"network"`
	TotalBytes int64 `json:"totalBytes"`
	UsedBytes  int64 `json:"usedBytes"`
	// AvailBytes leaves out what the filesystem reserves for root.
	AvailBytes int64 `json:"availBytes"`
	// Percent is -1 when Problem tells why there are no figures.
	Percent int    `json:"percent"`
	Problem string `json:"problem"`
}

// linuxDisks lists every mounted local filesystem, whatever its path, and the
// network ones by name only: asking a share whose server is gone would hold up
// everything else.
const linuxDisks = `d=$(df -PTkl 2>&1)
case $d in *%*) ;; *) d=$(df -PTk 2>&1) ;; esac
printf '%s\n' "$d" | sed -n '/^Filesystem /d;/^df: /{s/^/dferr /p;d;};s/^/disk /p'
awk '$3 ~ /^(nfs|nfs4|cifs|smb3|ceph)$/{print "netmount", $2}' /proc/mounts
`

// networkWait bounds the reading of network filesystems, networkAnswer that of
// a single one.
const (
	networkWait   = 8 * time.Second
	networkAnswer = "3"
	maxNetwork    = 16
	notResponding = "Not responding"
)

// readNetworkDisks fills in the network filesystems of st. It has a command of
// its own, so a share that hangs never makes the server look away.
func (m *Manager) readNetworkDisks(ctx context.Context, s Server, st *Status) {
	var script strings.Builder
	script.WriteString("export LC_ALL=C\ntimeout -k 1 1 true || exit 1\n")
	asked := 0
	for _, d := range st.Disks {
		if !d.Network || d.Problem != notResponding || asked == maxNetwork {
			continue
		}
		asked++
		script.WriteString("(d=$(timeout -k 1 " + networkAnswer + " df -PTk " + shellQuote(d.Mount) +
			` 2>&1); printf '%s\n' "$d" | sed -n '/^Filesystem /d;/^df: /{s/^/dferr /p;d;};/./s/^/disk /p') &` + "\n")
	}
	if asked == 0 {
		return
	}
	script.WriteString("wait\n")
	ctx, cancel := context.WithTimeout(ctx, networkWait)
	defer cancel()
	// What was printed before a failure still counts.
	res, _ := m.run(ctx, s, scripts{linux: script.String()}.build)
	answers := diskList{}
	for line := range strings.Lines(res.stdout) {
		key, rest, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		answers.read(key, rest)
	}
	for i := range st.Disks {
		for _, a := range answers.disks {
			if a.Mount == st.Disks[i].Mount && st.Disks[i].Network {
				a.Network = true
				st.Disks[i] = a
			}
		}
	}
}

// pseudoFilesystems hold no data of their own, or are full by design.
var pseudoFilesystems = []string{
	"tmpfs", "devtmpfs", "squashfs", "efivarfs", "iso9660", "udf", "ramfs", "erofs", "autofs", "nsfs", "fuse.snapfuse", "fuse.lxcfs",
	"proc", "sysfs", "cgroup", "cgroup2", "devfs",
}

var networkFilesystems = []string{"nfs", "nfs4", "cifs", "smb3", "ceph"}

var (
	// device type blocks used available capacity mount. A share and a mount
	// point may hold spaces.
	dfLine  = regexp.MustCompile(`^(.+?)\s+(\S+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\d+)%\s(.+)$`)
	dfError = regexp.MustCompile(`^df: (.+): ([^:]+)$`)
)

// diskList collects the filesystems of one reading, each once.
type diskList struct {
	disks []Disk
	seen  map[string]bool
}

func (l *diskList) add(d Disk, id string) {
	if l.seen == nil {
		l.seen = map[string]bool{}
	}
	if l.seen[id] || slices.ContainsFunc(l.disks, func(o Disk) bool { return o.Mount == d.Mount }) {
		return
	}
	l.seen[id] = true
	l.disks = append(l.disks, d)
}

// read takes one line of the probe that is about disks.
func (l *diskList) read(key, rest string) {
	switch key {
	case "disk":
		f := dfLine.FindStringSubmatch(rest)
		if f == nil || slices.Contains(pseudoFilesystems, f[2]) || atoi64(f[3]) == 0 {
			return
		}
		// Containers mount overlays; as the root it is the real disk.
		if f[2] == "overlay" && f[7] != "/" {
			return
		}
		// A disk mounted in several places is one disk. Programs name their
		// own filesystems, so there the name says nothing.
		id := f[1]
		if strings.HasPrefix(f[2], "fuse.") {
			id += " " + f[7]
		}
		l.add(Disk{
			Mount: f[7], Device: f[1], FSType: f[2], Network: slices.Contains(networkFilesystems, f[2]),
			TotalBytes: atoi64(f[3]) << 10, UsedBytes: atoi64(f[4]) << 10, AvailBytes: max(0, atoi64(f[5])) << 10,
			Percent: int(atoi64(f[6])),
		}, id)
	case "dferr":
		f := dfError.FindStringSubmatch(rest)
		// What this user may not see is not broken, and what is gone by now
		// was only being unmounted.
		if f == nil || f[2] == "Permission denied" || f[2] == "Operation not permitted" || f[2] == "No such file or directory" {
			return
		}
		mount := strings.Trim(f[1], "'")
		if strings.HasPrefix(mount, "/") {
			l.add(Disk{Mount: mount, Percent: -1, Problem: f[2]}, "error "+mount)
		}
	case "netmount":
		mount := unescapeMount(rest)
		l.add(Disk{Mount: mount, Network: true, Percent: -1, Problem: notResponding}, "network "+mount)
	case "diskb":
		f := strings.Fields(rest)
		if len(f) != 3 {
			return
		}
		total, free := atoi64(f[1]), atoi64(f[2])
		l.add(Disk{
			Mount: f[0], Device: f[0], TotalBytes: total, UsedBytes: total - free, AvailBytes: free, Percent: percent(total-free, total),
		}, f[0])
	}
}

// sorted lists the disks by path, so they keep their place as they fill up.
func (l *diskList) sorted() []Disk {
	out := append([]Disk{}, l.disks...)
	slices.SortFunc(out, func(a, b Disk) int { return strings.Compare(a.Mount, b.Mount) })
	return out
}

var octal = regexp.MustCompile(`\\[0-7]{3}`)

// unescapeMount undoes how /proc/mounts writes spaces and the like.
func unescapeMount(s string) string {
	return octal.ReplaceAllStringFunc(s, func(code string) string {
		n, _ := strconv.ParseUint(code[1:], 8, 8)
		return string([]byte{byte(n)})
	})
}
