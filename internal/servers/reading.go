package servers

import (
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	// maxChecks is how many servers are read at a time by the timer. A check
	// the user asked for does not wait.
	maxChecks = 4

	// Disks fill slowly and services seldom change, so they are not read each
	// time. What the system is, is read once per connection.
	disksEvery    = time.Minute
	servicesEvery = 5 * time.Minute

	// The CPU and the disks are measured between two readings. Too close
	// together they say little, and too far apart they say nothing about now.
	minSampleGap = time.Second
	maxSampleGap = 2 * time.Minute
)

// counters are those that only mean something against a later sample.
type counters struct {
	// uptime is the server's own clock, in seconds.
	uptime            float64
	cpuTotal, cpuIdle int64
	// Sectors of 512 bytes, -1 where the kernel does not tell.
	sectorsRead, sectorsWritten int64
}

// reading is the last one over a connection. The next only asks for what may
// have changed.
type reading struct {
	client     *ssh.Client
	status     Status
	sample     counters
	at         time.Time
	disksAt    time.Time
	servicesAt time.Time
}

// probePlan is what one check asks a Linux server for.
type probePlan struct {
	client *ssh.Client
	last   *reading
	// twice samples the counters here, as there is no earlier sample to use.
	twice, system, disks, services bool
}

func planProbe(client *ssh.Client, last *reading, now time.Time) probePlan {
	if last == nil || last.client != client {
		return probePlan{client: client, twice: true, system: true, disks: true, services: true}
	}
	gap := now.Sub(last.at)
	return probePlan{
		client: client, last: last,
		twice:    gap < minSampleGap || gap > maxSampleGap,
		disks:    now.Sub(last.disksAt) >= disksEvery,
		services: now.Sub(last.servicesAt) >= servicesEvery,
	}
}

// linuxSample reads all counters with one awk. Partitions, loop devices, LVM
// and RAID volumes are left out: their traffic is that of the disks below.
const linuxSample = `export LC_ALL=C PATH="$PATH:/usr/sbin:/sbin"
[ -r /proc/stat ] || { echo "/proc is not readable" >&2; exit 1; }
f="/proc/uptime /proc/stat /proc/meminfo /proc/loadavg"
[ -r /proc/diskstats ] && f="$f /proc/diskstats"
sample() { awk 'BEGIN{r=w=-1}
FILENAME=="/proc/uptime"{u=$1;next}
FILENAME=="/proc/stat"{if($1=="cpu"){t=0;for(n=2;n<=9;n++)t+=$n;i=$5+$6};next}
FILENAME=="/proc/meminfo"{if($1~/^(MemTotal|MemAvailable|MemFree|Buffers|Cached):$/)print "mem",$1,$2;next}
FILENAME=="/proc/loadavg"{print "load",$1,$2,$3;next}
$3~/^((sd|vd|hd|xvd)[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)$/{if(r<0)r=w=0;r+=$6;w+=$10}
END{printf "sample %s %.0f %.0f %.0f %.0f\n",u,t,i,r,w}' $f; }
sample
`

const linuxSystem = `echo "cpus $(grep -c ^processor /proc/cpuinfo)"
echo "kernel $(uname -sr)"
echo "host $(uname -n)"
echo "boot $(cat /proc/sys/kernel/random/boot_id 2>/dev/null)"
echo "client ${SSH_CONNECTION:-$SSH_CLIENT}"
(. /etc/os-release 2>/dev/null; echo "os ${PRETTY_NAME:-Linux}")
`

const linuxPackages = `[ -f /var/lib/dpkg/status ] && echo "packages $(stat -c %Y.%i.%s /var/lib/dpkg/status /var/lib/apt/lists /var/run/reboot-required 2>/dev/null | tr '\n' ' ')$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)"
`

var linuxServiceStates = `if command -v systemctl >/dev/null 2>&1; then
systemctl list-units --type=service --state=failed --plain --no-legend --no-pager 2>/dev/null | awk '{print "failed", $1}'
systemctl list-units --type=service --all --plain --no-legend --no-pager ` + linuxNotable() + ` 2>/dev/null | sed 's/^/svc /'
fi
`

func (p probePlan) script() string {
	var b strings.Builder
	b.WriteString(linuxSample)
	if p.twice {
		b.WriteString("sleep 0.5 2>/dev/null || sleep 1\nsample\n")
	}
	if p.system {
		b.WriteString(linuxSystem)
	}
	if p.disks {
		b.WriteString(linuxPackages)
		b.WriteString(linuxDisks)
	}
	if p.services {
		b.WriteString(linuxServiceStates)
	}
	b.WriteString("exit 0")
	return b.String()
}

// complete fills in what this check did not ask for, and measures against the
// earlier sample.
func (p probePlan) complete(st *Status, samples []counters) {
	if len(samples) == 0 {
		return
	}
	if p.last != nil {
		old := p.last.status
		if !p.system {
			st.CPUs, st.Kernel, st.Hostname, st.OS = old.CPUs, old.Kernel, old.Hostname, old.OS
			st.ConnectedFrom, st.MachineID = old.ConnectedFrom, old.MachineID
		}
		if !p.disks {
			st.Disks, st.PackageState = old.Disks, old.PackageState
		}
		if !p.services {
			st.Failed, st.Services = old.Failed, old.Services
		}
	}
	first := samples[0]
	if len(samples) == 1 && p.last != nil {
		first = p.last.sample
	}
	measure(st, first, samples[len(samples)-1])
}

func measure(st *Status, a, b counters) {
	if total := b.cpuTotal - a.cpuTotal; total > 0 {
		st.CPUPercent = percent(total-(b.cpuIdle-a.cpuIdle), total)
	}
	seconds := b.uptime - a.uptime
	if seconds <= 0 || a.sectorsRead < 0 || b.sectorsRead < a.sectorsRead || b.sectorsWritten < a.sectorsWritten {
		return
	}
	st.DiskReadBps = int64(float64(b.sectorsRead-a.sectorsRead) * 512 / seconds)
	st.DiskWriteBps = int64(float64(b.sectorsWritten-a.sectorsWritten) * 512 / seconds)
}

// keep remembers a reading for the next check, unless the connection is another
// one by now or the reading was told to expire meanwhile.
func (c *conn) keep(p probePlan, st Status, samples []counters, now time.Time) {
	if len(samples) == 0 {
		return
	}
	next := &reading{client: p.client, status: st, sample: samples[len(samples)-1], at: now, disksAt: now, servicesAt: now}
	if p.last != nil {
		if !p.disks {
			next.disksAt = p.last.disksAt
		}
		if !p.services {
			next.servicesAt = p.last.servicesAt
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.client == p.client && c.last == p.last {
		c.last = next
	}
}

// expire makes the next check read everything again.
func (c *conn) expire() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.last = nil
}

// ExpireReadings makes the next check of every server read everything, as the
// user expects from a refresh.
func (m *Manager) ExpireReadings() {
	m.mu.Lock()
	conns := make([]*conn, 0, len(m.conns))
	for _, c := range m.conns {
		conns = append(conns, c)
	}
	m.mu.Unlock()
	for _, c := range conns {
		c.expire()
	}
}

// parseSample reads "uptime total idle sectors-read sectors-written".
func parseSample(f []string) (counters, bool) {
	if len(f) != 5 {
		return counters{}, false
	}
	uptime, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return counters{}, false
	}
	return counters{uptime: uptime, cpuTotal: atoi64(f[1]), cpuIdle: atoi64(f[2]), sectorsRead: atoi64(f[3]), sectorsWritten: atoi64(f[4])}, true
}

func parseFloat(s string) float64 {
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return -1
	}
	return v
}
