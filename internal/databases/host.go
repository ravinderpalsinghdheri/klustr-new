package databases

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Filesystem is one mounted filesystem. The rates are nil when they cannot be
// told apart, as on btrfs, and on the first reading.
type Filesystem struct {
	Mount       string  `json:"mount"`
	Device      string  `json:"device"`
	Type        string  `json:"type"`
	TotalBytes  float64 `json:"totalBytes"`
	UsedBytes   float64 `json:"usedBytes"`
	FreeBytes   float64 `json:"freeBytes"`
	UsedPercent float64 `json:"usedPercent"`
	ReadOnly    bool    `json:"readOnly"`
	// Data marks the filesystem that holds the database.
	Data       bool     `json:"data"`
	New        bool     `json:"new"`
	ReadBPS    *float64 `json:"readBps"`
	WriteBPS   *float64 `json:"writeBps"`
	IOPS       *float64 `json:"iops"`
	LatencyMS  *float64 `json:"latencyMs"`
	number     string
	mountOrder int
}

// hostScript prints raw counters, so that two readings give the rates and the
// server does not have to wait in between.
const hostScript = `export LC_ALL=C PATH="$PATH:/usr/sbin:/sbin"
[ -r /proc/stat ] || { echo "only Linux servers give these figures" >&2; exit 1; }
sed -n 's/^cpu /cpu /p' /proc/stat
sed -n 's/^\(MemTotal\|MemAvailable\|MemFree\|Buffers\|Cached\):/mem \1/p' /proc/meminfo
echo "uptime $(cut -d. -f1 /proc/uptime)"
echo "hostname $(uname -n)"
sed 's/^/diskstat /' /proc/diskstats
for d in /sys/block/*; do echo "block ${d##*/}"; done
sed -n 's/^ *\([^ :]*\): *\(.*\)/net \1 \2/p' /proc/net/dev
sed 's/^/mount /' /proc/self/mountinfo
timeout 5 df -PTkl 2>/dev/null | sed '1d;s/^/df /'
exit 0`

var virtualDevices = []string{"loop", "ram", "zram", "dm-", "md", "sr", "fd", "nbd"}

type diskCounters struct{ reads, readSectors, readMS, writes, writeSectors, writeMS, busyMS float64 }

func (a diskCounters) sub(b diskCounters) diskCounters {
	return diskCounters{
		a.reads - b.reads, a.readSectors - b.readSectors, a.readMS - b.readMS,
		a.writes - b.writes, a.writeSectors - b.writeSectors, a.writeMS - b.writeMS, a.busyMS - b.busyMS,
	}
}

type hostRaw struct {
	at                time.Time
	cpuTotal, cpuIdle float64
	disks             map[string]diskCounters // By major:minor.
	whole             []string                // The physical disks.
	rx, tx            float64
	mem               map[string]float64
	uptime            float64
	filesystems       []Filesystem
}

func atof(s string) float64 {
	v, _ := strconv.ParseFloat(s, 64)
	return v
}

func unescapeMount(s string) string {
	for _, e := range [][2]string{{`\040`, " "}, {`\011`, "\t"}, {`\012`, "\n"}, {`\134`, `\`}} {
		s = strings.ReplaceAll(s, e[0], e[1])
	}
	return s
}

func parseHost(out string, at time.Time) hostRaw {
	raw := hostRaw{at: at, disks: map[string]diskCounters{}, mem: map[string]float64{}}
	numbers := map[string]string{} // Device name to major:minor.
	blocks := []string{}
	type mount struct {
		number   string
		readOnly bool
		order    int
	}
	mounts := map[string]mount{}
	for line := range strings.Lines(out) {
		key, rest, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		f := strings.Fields(rest)
		switch key {
		case "cpu":
			for i, v := range f[:min(8, len(f))] {
				raw.cpuTotal += atof(v)
				if i == 3 || i == 4 {
					raw.cpuIdle += atof(v)
				}
			}
		case "mem":
			if len(f) >= 2 {
				raw.mem[f[0]] = atof(f[1]) * 1024
			}
		case "uptime":
			raw.uptime = atof(rest)
		case "diskstat":
			if len(f) >= 13 {
				number := f[0] + ":" + f[1]
				numbers[f[2]] = number
				raw.disks[number] = diskCounters{atof(f[3]), atof(f[5]), atof(f[6]), atof(f[7]), atof(f[9]), atof(f[10]), atof(f[12])}
			}
		case "block":
			if !slices.ContainsFunc(virtualDevices, func(p string) bool { return strings.HasPrefix(rest, p) }) {
				blocks = append(blocks, rest)
			}
		case "net":
			if len(f) >= 10 && !strings.HasPrefix(f[0], "lo") && !strings.HasPrefix(f[0], "veth") && !strings.HasPrefix(f[0], "docker") &&
				!strings.HasPrefix(f[0], "br-") && !strings.HasPrefix(f[0], "cali") && !strings.HasPrefix(f[0], "cni") {
				raw.rx += atof(f[1])
				raw.tx += atof(f[9])
			}
		case "mount":
			if len(f) >= 6 {
				options := strings.Split(f[5], ",")
				mounts[unescapeMount(f[4])] = mount{f[2], slices.Contains(options, "ro"), len(mounts)}
			}
		case "df":
			if len(f) >= 7 {
				fs := Filesystem{
					Device: f[0], Type: f[1], TotalBytes: atof(f[2]) * 1024, UsedBytes: atof(f[3]) * 1024,
					FreeBytes: atof(f[4]) * 1024, Mount: strings.Join(f[6:], " "),
				}
				if !realFilesystem(fs) {
					continue
				}
				// Like df: what is reserved for root is not free.
				if room := fs.UsedBytes + fs.FreeBytes; room > 0 {
					fs.UsedPercent = fs.UsedBytes / room * 100
				}
				raw.filesystems = append(raw.filesystems, fs)
			}
		}
	}
	for _, name := range blocks {
		if n := numbers[name]; n != "" {
			raw.whole = append(raw.whole, n)
		}
	}
	for i := range raw.filesystems {
		fs := &raw.filesystems[i]
		mt := mounts[fs.Mount]
		fs.number, fs.ReadOnly, fs.mountOrder = mt.number, mt.readOnly, mt.order
	}
	return raw
}

func realFilesystem(fs Filesystem) bool {
	switch fs.Type {
	case "tmpfs", "devtmpfs", "overlay", "squashfs", "efivarfs", "ramfs", "proc", "sysfs", "iso9660", "fuse.snapfuse", "nsfs", "autofs":
		return false
	}
	return fs.TotalBytes > 0 && !strings.HasPrefix(fs.Mount, "/snap/") && !strings.HasPrefix(fs.Mount, "/var/lib/docker/") &&
		!strings.HasPrefix(fs.Mount, "/run/")
}

// hostMetrics turns two readings into figures. before is nil on the first one.
func hostMetrics(raw hostRaw, before *hostRaw, dataDir string, metrics map[string]float64) []Filesystem {
	if total := raw.mem["MemTotal"]; total > 0 {
		available, ok := raw.mem["MemAvailable"]
		if !ok {
			available = raw.mem["MemFree"] + raw.mem["Buffers"] + raw.mem["Cached"]
		}
		metrics["mem_total_bytes"], metrics["mem_used_bytes"] = total, total-available
		metrics["mem_pct"] = (total - available) / total * 100
	}
	if raw.uptime > 0 {
		metrics["host_uptime_s"] = raw.uptime
	}
	filesystems := raw.filesystems
	data := -1
	for i, fs := range filesystems {
		inside := dataDir != "" && (fs.Mount == "/" || dataDir == fs.Mount || strings.HasPrefix(dataDir, fs.Mount+"/"))
		if inside && (data < 0 || len(fs.Mount) > len(filesystems[data].Mount)) {
			data = i
		}
	}
	if data >= 0 {
		filesystems[data].Data = true
		metrics["disk_pct"], metrics["disk_free_bytes"] = filesystems[data].UsedPercent, filesystems[data].FreeBytes
	} else {
		for _, fs := range filesystems {
			if !fs.ReadOnly && fs.UsedPercent >= metrics["disk_pct"] {
				metrics["disk_pct"], metrics["disk_free_bytes"] = fs.UsedPercent, fs.FreeBytes
			}
		}
	}
	if before == nil || raw.uptime < before.uptime {
		return filesystems
	}
	seconds := raw.at.Sub(before.at).Seconds()
	if total := raw.cpuTotal - before.cpuTotal; total > 0 {
		metrics["cpu_pct"] = max(0, min(100, (total-(raw.cpuIdle-before.cpuIdle))/total*100))
	}
	if seconds <= 0 {
		return filesystems
	}
	if raw.rx >= before.rx && raw.tx >= before.tx {
		metrics["net_rx_bps"], metrics["net_tx_bps"] = (raw.rx-before.rx)/seconds, (raw.tx-before.tx)/seconds
	}
	var sum diskCounters
	busiest, disks := 0.0, 0
	for _, number := range raw.whole {
		old, ok := before.disks[number]
		if !ok {
			continue
		}
		d := raw.disks[number].sub(old)
		if d.reads < 0 || d.writes < 0 {
			continue
		}
		disks++
		sum.reads += d.reads
		sum.writes += d.writes
		sum.readSectors += d.readSectors
		sum.writeSectors += d.writeSectors
		sum.readMS += d.readMS
		sum.writeMS += d.writeMS
		busiest = max(busiest, d.busyMS/(seconds*10))
	}
	if disks > 0 {
		metrics["disk_read_bps"], metrics["disk_write_bps"] = sum.readSectors*512/seconds, sum.writeSectors*512/seconds
		metrics["disk_read_iops"], metrics["disk_write_iops"] = sum.reads/seconds, sum.writes/seconds
		metrics["disk_busy_pct"] = min(100, busiest)
		// Without I/O there is no latency to speak of.
		if n := sum.reads + sum.writes; n > 0 {
			metrics["disk_latency_ms"] = (sum.readMS + sum.writeMS) / n
		}
	}
	for i := range filesystems {
		fs := &filesystems[i]
		old, ok := before.disks[fs.number]
		if !ok {
			continue
		}
		d := raw.disks[fs.number].sub(old)
		if d.reads < 0 || d.writes < 0 {
			continue
		}
		fs.ReadBPS, fs.WriteBPS = limit(d.readSectors*512/seconds), limit(d.writeSectors*512/seconds)
		fs.IOPS = limit((d.reads + d.writes) / seconds)
		if n := d.reads + d.writes; n > 0 {
			fs.LatencyMS = limit((d.readMS + d.writeMS) / n)
		}
	}
	return filesystems
}

// prometheusHost reads the figures node_exporter gave a Prometheus server.
func prometheusHost(ctx context.Context, base, instance string, metrics map[string]float64) ([]Filesystem, error) {
	sel := `instance=` + strconv.Quote(instance)
	disks := sel + `,device!~"loop.*|ram.*|zram.*|dm-.*|md.*|sr.*"`
	nics := sel + `,device!~"lo|veth.*|docker.*|br-.*|cali.*|cni.*"`
	queries := []struct{ metric, query string }{
		{"cpu_pct", `100 * (1 - avg(sum by (cpu) (rate(node_cpu_seconds_total{` + sel + `,mode=~"idle|iowait"}[2m]))))`},
		{"mem_total_bytes", `node_memory_MemTotal_bytes{` + sel + `}`},
		{"mem_used_bytes", `node_memory_MemTotal_bytes{` + sel + `} - node_memory_MemAvailable_bytes{` + sel + `}`},
		{"disk_read_bps", `sum(rate(node_disk_read_bytes_total{` + disks + `}[2m]))`},
		{"disk_write_bps", `sum(rate(node_disk_written_bytes_total{` + disks + `}[2m]))`},
		{"disk_read_iops", `sum(rate(node_disk_reads_completed_total{` + disks + `}[2m]))`},
		{"disk_write_iops", `sum(rate(node_disk_writes_completed_total{` + disks + `}[2m]))`},
		{"disk_busy_pct", `100 * max(rate(node_disk_io_time_seconds_total{` + disks + `}[2m]))`},
		{"net_rx_bps", `sum(rate(node_network_receive_bytes_total{` + nics + `}[2m]))`},
		{"net_tx_bps", `sum(rate(node_network_transmit_bytes_total{` + nics + `}[2m]))`},
	}
	for _, q := range queries {
		result, err := prometheusQuery(ctx, base, q.query)
		if err != nil {
			return nil, err
		}
		if len(result) > 0 {
			metrics[q.metric] = result[0].value
		}
	}
	if len(metrics) == 0 {
		return nil, fmt.Errorf("prometheus has no node_exporter figures for instance %q", instance)
	}
	if total := metrics["mem_total_bytes"]; total > 0 {
		metrics["mem_pct"] = metrics["mem_used_bytes"] / total * 100
	}
	fsSel := `{` + sel + `,fstype!~"tmpfs|devtmpfs|overlay|squashfs|ramfs"}`
	sizes, err := prometheusQuery(ctx, base, `node_filesystem_size_bytes`+fsSel)
	if err != nil {
		return nil, err
	}
	avail, err := prometheusQuery(ctx, base, `node_filesystem_avail_bytes`+fsSel)
	if err != nil {
		return nil, err
	}
	free := map[string]float64{}
	for _, a := range avail {
		free[a.labels["mountpoint"]] = a.value
	}
	filesystems := []Filesystem{}
	for _, s := range sizes {
		fs := Filesystem{Mount: s.labels["mountpoint"], Device: s.labels["device"], Type: s.labels["fstype"], TotalBytes: s.value, FreeBytes: free[s.labels["mountpoint"]]}
		if !realFilesystem(fs) {
			continue
		}
		fs.UsedBytes = fs.TotalBytes - fs.FreeBytes
		fs.UsedPercent = fs.UsedBytes / fs.TotalBytes * 100
		if fs.UsedPercent >= metrics["disk_pct"] {
			metrics["disk_pct"], metrics["disk_free_bytes"] = fs.UsedPercent, fs.FreeBytes
		}
		filesystems = append(filesystems, fs)
	}
	return filesystems, nil
}

type promSample struct {
	labels map[string]string
	value  float64
}

func prometheusQuery(ctx context.Context, base, query string) ([]promSample, error) {
	u, err := url.Parse(strings.TrimRight(base, "/"))
	if err != nil || u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("the Prometheus address must start with http:// or https://")
	}
	u = u.JoinPath("api/v1/query")
	u.RawQuery = url.Values{"query": {query}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("prometheus: %w", errors.Unwrap(err))
	}
	defer func() { _ = res.Body.Close() }()
	var body struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			Result []struct {
				Metric map[string]string `json:"metric"`
				Value  [2]any            `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxAnswer)).Decode(&body); err != nil {
		return nil, fmt.Errorf("prometheus answered with status %s", res.Status)
	}
	if body.Status != "success" {
		return nil, errors.New("prometheus: " + clip(body.Error))
	}
	out := []promSample{}
	for _, r := range body.Data.Result {
		text, _ := r.Value[1].(string)
		if v, err := strconv.ParseFloat(text, 64); err == nil && v == v {
			out = append(out, promSample{r.Metric, v})
		}
	}
	return out, nil
}
