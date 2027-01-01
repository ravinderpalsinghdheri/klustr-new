package servers

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite" // The history file.
)

// metricsHistory keeps the readings of every server on this computer: one
// average a minute for a week, and one for five minutes after that. Nothing is
// written on a server.
type metricsHistory struct {
	path string
	// maxBytes caps the file; what is oldest goes first.
	maxBytes int64

	mu  sync.Mutex
	db  *sql.DB
	err error
	// pending are the averages of the minute under way, written together when
	// it ends.
	pending  map[string]*runningMeans
	minute   int64
	rolledAt time.Time
	prunedAt time.Time
}

const (
	spanSeconds    = 300
	minutesKept    = 7 * 24 * time.Hour
	historyPoints  = 240
	minHistoryStep = 120
	maxHistoryFile = 200 << 20

	defaultHistoryDays = 30
)

// HistoryDays are the choices for how long the history goes back.
var HistoryDays = []int{1, 7, 30}

// metricNames are the columns of both tables, in the order of a metricValues.
var metricNames = []string{"cpu", "memory", "disk", "load", "disk_read", "disk_write"}

// metricValues holds one value per metric, -1 where nothing was measured.
type metricValues [6]float64

type runningMeans struct {
	sum metricValues
	n   [len(metricValues{})]int
}

// MetricPoint is one step of a chart. Value is null where nothing was measured.
type MetricPoint struct {
	Time  int64    `json:"time"`
	Value *float64 `json:"value"`
}

type MetricSeries struct {
	Metric string        `json:"metric"`
	Points []MetricPoint `json:"points"`
}

// HistoryInfo is how long the history is kept and how large its file is.
type HistoryInfo struct {
	Days     int   `json:"days"`
	Choices  []int `json:"choices"`
	Bytes    int64 `json:"bytes"`
	MaxBytes int64 `json:"maxBytes"`
}

func newMetricsHistory(path string) *metricsHistory {
	return &metricsHistory{path: path, maxBytes: maxHistoryFile, pending: map[string]*runningMeans{}}
}

func metricsOf(st Status) metricValues {
	v := metricValues{float64(st.CPUPercent), float64(st.MemPercent), ownDiskPercent(st.Disks), st.Load1, float64(st.DiskReadBps), float64(st.DiskWriteBps)}
	return v
}

// ownDiskPercent is how full the server's own disks are together, as df counts
// it. Datasets of a ZFS pool share its free space.
func ownDiskPercent(disks []Disk) float64 {
	var used, avail int64
	pools := map[string]int64{}
	for _, d := range disks {
		if d.Network || d.Problem != "" {
			continue
		}
		used += d.UsedBytes
		if d.FSType == "zfs" {
			pool, _, _ := strings.Cut(d.Device, "/")
			pools[pool] = max(pools[pool], d.AvailBytes)
			continue
		}
		avail += d.AvailBytes
	}
	for _, free := range pools {
		avail += free
	}
	if used+avail <= 0 {
		return -1
	}
	return float64(used) * 100 / float64(used+avail)
}

// open is called with the lock held, and opens the file on first use.
func (h *metricsHistory) open() error {
	if h.db != nil || h.err != nil {
		return h.err
	}
	h.db, h.err = openMetricsFile(h.path)
	if h.err != nil {
		h.err = fmt.Errorf("opening the metrics history: %w", h.err)
	}
	return h.err
}

func openMetricsFile(path string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// Created here first, so that nobody else can read it.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	_ = f.Close()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(5000)&_pragma=auto_vacuum(INCREMENTAL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	columns := strings.Join(metricNames, " REAL, ") + " REAL"
	for _, table := range []string{"minutes", "spans"} {
		_, err = db.Exec(`CREATE TABLE IF NOT EXISTS ` + table + ` (server TEXT NOT NULL, ts INTEGER NOT NULL, ` + columns + `, PRIMARY KEY (server, ts)) WITHOUT ROWID`)
		if err != nil {
			break
		}
	}
	if err == nil {
		_, err = db.Exec(`CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID`)
	}
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// add counts a reading into the average of its minute.
func (h *metricsHistory) add(server string, values metricValues, at time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.open() != nil {
		return
	}
	if minute := at.Unix() / 60 * 60; minute != h.minute {
		h.flush()
		h.minute = minute
		h.tidy(at)
	}
	means := h.pending[server]
	if means == nil {
		means = &runningMeans{}
		h.pending[server] = means
	}
	for i, v := range values {
		if v >= 0 {
			means.sum[i] += v
			means.n[i]++
		}
	}
}

// flush writes the minute under way, of all servers in one go.
func (h *metricsHistory) flush() {
	if len(h.pending) == 0 || h.db == nil {
		return
	}
	pending := h.pending
	h.pending = map[string]*runningMeans{}
	tx, err := h.db.Begin()
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback() }()
	insert := `INSERT OR REPLACE INTO minutes VALUES (?, ?` + strings.Repeat(", ?", len(metricNames)) + `)`
	for server, means := range pending {
		row := []any{server, h.minute}
		for i, n := range means.n {
			if n == 0 {
				row = append(row, nil)
			} else {
				row = append(row, means.sum[i]/float64(n))
			}
		}
		if _, err := tx.Exec(insert, row...); err != nil {
			return
		}
	}
	_ = tx.Commit()
}

func averages() string {
	out := make([]string, len(metricNames))
	for i, name := range metricNames {
		out[i] = "avg(" + name + ")"
	}
	return strings.Join(out, ", ")
}

// tidy averages the finished five minutes, and once an hour drops what is old.
func (h *metricsHistory) tidy(now time.Time) {
	if now.Sub(h.rolledAt) >= spanSeconds*time.Second {
		h.rolledAt = now
		h.roll(now)
	}
	if now.Sub(h.prunedAt) >= time.Hour {
		h.prunedAt = now
		h.prune(now)
	}
}

func (h *metricsHistory) roll(now time.Time) {
	var last sql.NullInt64
	if h.db.QueryRow(`SELECT max(ts) FROM spans`).Scan(&last) != nil {
		return
	}
	// A span that was read while it still ran is averaged once more.
	_, _ = h.db.Exec(`INSERT OR REPLACE INTO spans SELECT server, ts / ?1 * ?1, `+averages()+` FROM minutes WHERE ts >= ?2 AND ts < ?3 GROUP BY server, ts / ?1`,
		spanSeconds, last.Int64, now.Unix()/spanSeconds*spanSeconds)
}

func (h *metricsHistory) prune(now time.Time) {
	kept := time.Duration(h.days()) * 24 * time.Hour
	_, _ = h.db.Exec(`DELETE FROM minutes WHERE ts < ?`, now.Add(-min(kept, minutesKept)).Unix())
	_, _ = h.db.Exec(`DELETE FROM spans WHERE ts < ?`, now.Add(-kept).Unix())
	// Each round drops the oldest tenth.
	for range 30 {
		if h.size() <= h.maxBytes {
			break
		}
		for _, table := range []string{"minutes", "spans"} {
			_, _ = h.db.Exec(`DELETE FROM ` + table + ` WHERE ts <= (SELECT min(ts) + (max(ts) - min(ts)) / 10 FROM ` + table + `)`)
		}
	}
	// Each step of this pragma frees one page.
	if rows, err := h.db.Query(`PRAGMA incremental_vacuum`); err == nil {
		for rows.Next() {
		}
		_ = rows.Close()
	}
}

// size is what the readings take, without the pages that are free again.
func (h *metricsHistory) size() int64 {
	var pages, free, page int64
	if h.db.QueryRow(`PRAGMA page_count`).Scan(&pages) != nil || h.db.QueryRow(`PRAGMA freelist_count`).Scan(&free) != nil ||
		h.db.QueryRow(`PRAGMA page_size`).Scan(&page) != nil {
		return 0
	}
	return (pages - free) * page
}

func (h *metricsHistory) days() int {
	days := defaultHistoryDays
	_ = h.db.QueryRow(`SELECT value FROM settings WHERE name = 'days'`).Scan(&days)
	return days
}

func (h *metricsHistory) info() (HistoryInfo, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	info := HistoryInfo{Days: defaultHistoryDays, Choices: slices.Clone(HistoryDays), MaxBytes: h.maxBytes}
	if err := h.open(); err != nil {
		return info, err
	}
	info.Days, info.Bytes = h.days(), h.size()
	return info, nil
}

func (h *metricsHistory) setDays(days int, now time.Time) error {
	if !slices.Contains(HistoryDays, days) {
		return fmt.Errorf("the history cannot be kept for %d days", days)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.open(); err != nil {
		return err
	}
	if _, err := h.db.Exec(`INSERT OR REPLACE INTO settings VALUES ('days', ?)`, days); err != nil {
		return err
	}
	h.prune(now)
	return nil
}

// series averages a period into the steps of a chart. Readings came every
// seconds apart; a shorter step would have holes. A step without a reading
// stays empty.
func (h *metricsHistory) series(server string, period time.Duration, every int, now time.Time) ([]MetricSeries, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.open(); err != nil {
		return []MetricSeries{}, err
	}
	table, base := "minutes", int64(60)
	if period > 24*time.Hour {
		table, base = "spans", spanSeconds
	}
	step := max(minHistoryStep, int64(every)*2, int64(period.Seconds())/historyPoints)
	step = (step + base - 1) / base * base
	start := now.Add(-period).Unix() / step * step
	n := int((now.Unix()-start)/step) + 1

	sums := make([]runningMeans, n)
	count := func(ts int64, values []sql.NullFloat64) {
		i := int((ts - start) / step)
		if i < 0 || i >= n {
			return
		}
		for m, v := range values {
			if v.Valid {
				sums[i].sum[m] += v.Float64
				sums[i].n[m]++
			}
		}
	}
	read := func(table string, from int64) error {
		rows, err := h.db.Query(`SELECT ts, `+strings.Join(metricNames, ", ")+` FROM `+table+` WHERE server = ? AND ts >= ?`, server, from)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var ts int64
			values := make([]sql.NullFloat64, len(metricNames))
			into := []any{&ts}
			for i := range values {
				into = append(into, &values[i])
			}
			if err := rows.Scan(into...); err != nil {
				return err
			}
			count(ts, values)
		}
		return rows.Err()
	}
	if err := read(table, start); err != nil {
		return []MetricSeries{}, err
	}
	if table == "spans" {
		// The last minutes are not averaged yet.
		var last sql.NullInt64
		if err := h.db.QueryRow(`SELECT max(ts) FROM spans`).Scan(&last); err != nil {
			return []MetricSeries{}, err
		}
		if err := read("minutes", max(start, last.Int64+spanSeconds)); err != nil {
			return []MetricSeries{}, err
		}
	}
	if means := h.pending[server]; means != nil {
		values := make([]sql.NullFloat64, len(metricNames))
		for i, count := range means.n {
			if count > 0 {
				values[i] = sql.NullFloat64{Float64: means.sum[i] / float64(count), Valid: true}
			}
		}
		count(h.minute, values)
	}

	out := make([]MetricSeries, len(metricNames))
	for m, name := range metricNames {
		out[m] = MetricSeries{Metric: name, Points: make([]MetricPoint, n)}
		for i := range sums {
			out[m].Points[i].Time = start + int64(i)*step
			if c := sums[i].n[m]; c > 0 {
				v := sums[i].sum[m] / float64(c)
				out[m].Points[i].Value = &v
			}
		}
	}
	return out, nil
}

func (h *metricsHistory) forget(server string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.pending, server)
	if h.open() != nil {
		return
	}
	for _, table := range []string{"minutes", "spans"} {
		_, _ = h.db.Exec(`DELETE FROM `+table+` WHERE server = ?`, server)
	}
}

func (h *metricsHistory) close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.db != nil {
		h.flush()
		_ = h.db.Close()
	}
	h.db, h.err = nil, errors.New("the metrics history is closed")
}

var errNoHistory = errors.New("no metrics history on this computer")

// MetricsHistory returns the readings of the last hours of a server, for
// charts. every is the seconds between two readings.
func (m *Manager) MetricsHistory(id string, hours, every int) ([]MetricSeries, error) {
	if m.metrics == nil {
		return []MetricSeries{}, errNoHistory
	}
	if hours < 1 || hours > 24*30 {
		return []MetricSeries{}, fmt.Errorf("no history of %d hours", hours)
	}
	return m.metrics.series(id, time.Duration(hours)*time.Hour, min(max(every, 0), 3600), time.Now())
}

func (m *Manager) HistoryInfo() (HistoryInfo, error) {
	if m.metrics == nil {
		return HistoryInfo{Choices: []int{}}, errNoHistory
	}
	return m.metrics.info()
}

// SetHistoryDays changes how long the history goes back and drops what is
// older.
func (m *Manager) SetHistoryDays(days int) error {
	if m.metrics == nil {
		return errNoHistory
	}
	return m.metrics.setDays(days, time.Now())
}
