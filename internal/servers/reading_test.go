package servers

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestPlanProbeAsksOnlyForWhatMayHaveChanged(t *testing.T) {
	client, other := &ssh.Client{}, &ssh.Client{}
	now := time.Now()
	last := &reading{client: client, at: now.Add(-10 * time.Second), disksAt: now.Add(-10 * time.Second), servicesAt: now.Add(-2 * time.Minute)}
	for name, tt := range map[string]struct {
		client                         *ssh.Client
		last                           *reading
		at                             time.Time
		twice, system, disks, services bool
	}{
		"first":            {client, nil, now, true, true, true, true},
		"new connection":   {other, last, now, true, true, true, true},
		"soon after":       {client, last, now, false, false, false, false},
		"a minute later":   {client, last, now.Add(time.Minute), false, false, true, false},
		"four minutes on":  {client, last, now.Add(4 * time.Minute), true, false, true, true},
		"at the same time": {client, last, last.at.Add(time.Millisecond), true, false, false, false},
	} {
		p := planProbe(tt.client, tt.last, tt.at)
		if p.twice != tt.twice || p.system != tt.system || p.disks != tt.disks || p.services != tt.services {
			t.Errorf("%s: plan = %+v", name, p)
		}
		script := p.script()
		if strings.Contains(script, "systemctl") != tt.services || strings.Contains(script, "df -PTkl") != tt.disks || strings.Contains(script, "uname") != tt.system {
			t.Errorf("%s: script = %s", name, script)
		}
	}
}

func TestReadingBuildsOnTheLast(t *testing.T) {
	old := Status{CPUs: 4, OS: "Ubuntu", Hostname: "web", MachineID: "b/web", Disks: []Disk{{Mount: "/"}}, Failed: []string{"x"}, Services: []Service{{Name: "ssh"}}, PackageState: "p"}
	p := probePlan{last: &reading{status: old, sample: counters{uptime: 100, cpuTotal: 1000, cpuIdle: 900, sectorsRead: 10, sectorsWritten: 10}}}
	st, samples := parseReading("sample 110 2000 1400 30 10\nload 1 2 3\nmem MemTotal: 100\nmem MemAvailable: 40\n")
	p.complete(&st, samples)
	if st.CPUPercent != 50 || st.MemPercent != 60 || st.DiskReadBps != 1024 || st.DiskWriteBps != 0 || st.CPUs != 4 || st.MachineID != "b/web" ||
		len(st.Disks) != 1 || len(st.Services) != 1 || len(st.Failed) != 1 || st.PackageState != "p" {
		t.Errorf("status = %+v", st)
	}
	// Counters that went back, as after a restart, give no figure.
	st, samples = parseReading("sample 5 10 5 1 1\n")
	p.complete(&st, samples)
	if st.CPUPercent != -1 || st.DiskReadBps != -1 {
		t.Errorf("status = %+v", st)
	}
}

func TestChecksReadTheSameAgain(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	m.metrics = newMetricsHistory(filepath.Join(t.TempDir(), "h.db"))
	first := wantState(t, m, id, StateOnline)
	second := wantState(t, m, id, StateOnline)
	if first.CPUPercent < 0 || first.Load1 < 0 || first.UptimeSeconds <= 0 {
		t.Errorf("first = %+v", first)
	}
	if second.OS != first.OS || second.CPUs != first.CPUs || len(second.Disks) != len(first.Disks) || second.MemTotalBytes != first.MemTotalBytes {
		t.Errorf("second = %+v", second)
	}
	series, err := m.MetricsHistory(id, 1, 30)
	if err != nil || series[1].Points[len(series[1].Points)-1].Value == nil {
		t.Errorf("series = %+v, %v", series, err)
	}
	m.metrics.close()
}

func historyAt(t *testing.T) (*metricsHistory, time.Time) {
	t.Helper()
	h := newMetricsHistory(filepath.Join(t.TempDir(), "c", "h.db"))
	t.Cleanup(h.close)
	return h, time.Unix(1_800_000_000, 0)
}

func measured(s MetricSeries) (n int, last float64) {
	for _, p := range s.Points {
		if p.Value != nil {
			n++
			last = *p.Value
		}
	}
	return n, last
}

func TestMetricsHistory(t *testing.T) {
	h, start := historyAt(t)
	// Two days at a reading a half minute, with an hour's gap.
	end := start.Add(48 * time.Hour)
	for at := start; at.Before(end); at = at.Add(30 * time.Second) {
		if d := at.Sub(start); d > 47*time.Hour && d < 47*time.Hour+30*time.Minute {
			continue
		}
		h.add("a", metricValues{10, 20, 30, 0.5, -1, 0}, at)
	}
	hour, err := h.series("a", time.Hour, 30, end)
	if err != nil {
		t.Fatal(err)
	}
	if n, v := measured(hour[0]); len(hour[0].Points) != 31 || n < 14 || n > 17 || v != 10 {
		t.Errorf("hour: %d of %d, last %v", n, len(hour[0].Points), v)
	}
	if n, _ := measured(hour[4]); n != 0 {
		t.Errorf("an unknown metric has %d points", n)
	}
	week, err := h.series("a", 7*24*time.Hour, 30, end)
	if err != nil {
		t.Fatal(err)
	}
	if n, v := measured(week[2]); n < 60 || v != 30 || len(week[2].Points) > historyPoints+1 {
		t.Errorf("week: %d of %d, last %v", n, len(week[2].Points), v)
	}
	if info, err := os.Stat(h.path); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("file = %v, %v", info, err)
	}
	if err := h.setDays(5, end); err == nil {
		t.Error("took 5 days")
	}
	if err := h.setDays(1, end); err != nil {
		t.Fatal(err)
	}
	var oldest int64
	_ = h.db.QueryRow(`SELECT min(ts) FROM minutes`).Scan(&oldest)
	if oldest < end.Add(-24*time.Hour).Unix() {
		t.Error("kept more than a day")
	}
	h.forget("a")
	if s, _ := h.series("a", time.Hour, 30, end); func() int { n, _ := measured(s[0]); return n }() != 0 {
		t.Error("a removed server is still there")
	}
}

func TestMetricsHistoryStaysSmall(t *testing.T) {
	h, start := historyAt(t)
	h.maxBytes = 300 << 10
	for i := range 3 * 24 * 60 {
		h.add(fmt.Sprint("s", i%4), metricValues{1.5, 2.5, 3.5, 4.5, 5.5, 6.5}, start.Add(time.Duration(i)*time.Minute))
	}
	h.mu.Lock()
	h.prune(start.Add(72 * time.Hour))
	size := h.size()
	h.mu.Unlock()
	if size > h.maxBytes {
		t.Errorf("size = %d", size)
	}
	s, err := h.series("s3", time.Hour, 60, start.Add(72*time.Hour))
	if n, _ := measured(s[0]); err != nil || n == 0 {
		t.Errorf("the newest readings are gone: %v", err)
	}
}

func TestOwnDiskPercent(t *testing.T) {
	disks := []Disk{
		{UsedBytes: 50, AvailBytes: 50, FSType: "ext4"},
		{UsedBytes: 900, AvailBytes: 0, FSType: "nfs", Network: true},
		{UsedBytes: 10, AvailBytes: 45, FSType: "zfs", Device: "tank/a"},
		{UsedBytes: 10, AvailBytes: 45, FSType: "zfs", Device: "tank/b"},
	}
	if got := ownDiskPercent(disks); got < 42 || got > 43 {
		t.Errorf("percent = %v", got)
	}
	if got := ownDiskPercent(nil); got != -1 {
		t.Errorf("none = %v", got)
	}
}
