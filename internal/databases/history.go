package databases

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite" // The history file.
)

const (
	rawKept     = 7 * 24 * time.Hour
	rollupKept  = 90 * 24 * time.Hour
	alertsKept  = 90 * 24 * time.Hour
	rollupStep  = 5 * 60
	rawRange    = 24 * time.Hour
	chartPoints = 240
)

// history holds the readings: every one for a week, five-minute averages for
// ninety days.
type history struct{ db *sql.DB }

func openHistory(path string) (*history, error) {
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
	_, err = db.Exec(`
CREATE TABLE IF NOT EXISTS samples (instance TEXT NOT NULL, ts INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (instance, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS rollups (instance TEXT NOT NULL, ts INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (instance, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, started INTEGER NOT NULL, state TEXT NOT NULL, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS mounts (instance TEXT NOT NULL, mount TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (instance, mount)) WITHOUT ROWID;`)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return &history{db}, nil
}

func (h *history) add(instance string, at time.Time, metrics map[string]float64) error {
	raw, err := json.Marshal(metrics)
	if err != nil {
		return err
	}
	_, err = h.db.Exec(`INSERT OR REPLACE INTO samples VALUES (?, ?, ?)`, instance, at.Unix(), raw)
	return err
}

type average struct {
	sum, n float64
}

// scan calls visit for every reading in [from, to).
func (h *history) scan(table, instance string, from, to int64, visit func(ts int64, metrics map[string]float64)) error {
	rows, err := h.db.Query(`SELECT ts, data FROM `+table+` WHERE instance = ? AND ts >= ? AND ts < ? ORDER BY ts`, instance, from, to)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var ts int64
		var raw []byte
		if err := rows.Scan(&ts, &raw); err != nil {
			return err
		}
		metrics := map[string]float64{}
		if json.Unmarshal(raw, &metrics) == nil {
			visit(ts, metrics)
		}
	}
	return rows.Err()
}

// rollup averages the completed five-minute spans and drops what is too old.
func (h *history) rollup(instances []string, now time.Time) error {
	end := now.Unix() / rollupStep * rollupStep
	for _, id := range instances {
		var last sql.NullInt64
		if err := h.db.QueryRow(`SELECT MAX(ts) FROM rollups WHERE instance = ?`, id).Scan(&last); err != nil {
			return err
		}
		from := now.Add(-rawKept).Unix()
		if last.Valid {
			from = max(from, last.Int64+rollupStep)
		}
		spans := map[int64]map[string]average{}
		err := h.scan("samples", id, from, end, func(ts int64, metrics map[string]float64) {
			span := ts / rollupStep * rollupStep
			if spans[span] == nil {
				spans[span] = map[string]average{}
			}
			for k, v := range metrics {
				a := spans[span][k]
				spans[span][k] = average{a.sum + v, a.n + 1}
			}
		})
		if err != nil {
			return err
		}
		for span, sums := range spans {
			means := make(map[string]float64, len(sums))
			for k, a := range sums {
				means[k] = a.sum / a.n
			}
			raw, _ := json.Marshal(means)
			if _, err := h.db.Exec(`INSERT OR REPLACE INTO rollups VALUES (?, ?, ?)`, id, span, raw); err != nil {
				return err
			}
		}
	}
	_, err := h.db.Exec(`DELETE FROM samples WHERE ts < ?`, now.Add(-rawKept).Unix())
	_, err2 := h.db.Exec(`DELETE FROM rollups WHERE ts < ?`, now.Add(-rollupKept).Unix())
	_, err3 := h.db.Exec(`DELETE FROM alerts WHERE state = 'resolved' AND started < ?`, now.Add(-alertsKept).Unix())
	_, err4 := h.db.Exec(`PRAGMA incremental_vacuum`)
	return errors.Join(err, err2, err3, err4)
}

// Point is one step of a chart. Value is null where nothing was measured.
type Point struct {
	Time  int64    `json:"time"`
	Value *float64 `json:"value"`
}

type Series struct {
	InstanceID string  `json:"instanceId"`
	Metric     string  `json:"metric"`
	Points     []Point `json:"points"`
}

func tableFor(from, now time.Time) string {
	if now.Sub(from) > rawRange {
		return "rollups"
	}
	return "samples"
}

// series averages the readings into steps of a chart. Steps without a reading
// stay empty, so a gap shows as one.
func (h *history) series(instance string, metrics []string, from, to, now time.Time, interval int) ([]Series, error) {
	table := tableFor(from, now)
	if to.Sub(from) >= 24*time.Hour {
		// A step of the chart is no shorter than an average is.
		table = "rollups"
	}
	step := max(int64(interval), (to.Unix()-from.Unix())/chartPoints)
	if table == "rollups" {
		step = max(step, rollupStep)
	} else {
		// A step shorter than two readings would have holes.
		step = max(step, int64(interval)*2)
	}
	start := from.Unix() / step * step
	n := int((to.Unix()-start)/step) + 1
	sums := make(map[string][]average, len(metrics))
	for _, m := range metrics {
		sums[m] = make([]average, n)
	}
	visit := func(ts int64, values map[string]float64) {
		i := int((ts - start) / step)
		if i < 0 || i >= n {
			return
		}
		for m, s := range sums {
			if v, ok := values[m]; ok {
				s[i].sum += v
				s[i].n++
			}
		}
	}
	if err := h.scan(table, instance, start, to.Unix()+1, visit); err != nil {
		return nil, err
	}
	if table == "rollups" {
		// The last minutes are not averaged yet.
		tail := max(start, now.Unix()/rollupStep*rollupStep-rollupStep)
		if err := h.scan("samples", instance, tail, to.Unix()+1, visit); err != nil {
			return nil, err
		}
	}
	out := make([]Series, 0, len(metrics))
	for _, m := range metrics {
		points := make([]Point, n)
		for i, a := range sums[m] {
			points[i].Time = start + int64(i)*step
			if a.n > 0 {
				v := a.sum / a.n
				points[i].Value = &v
			}
		}
		out = append(out, Series{InstanceID: instance, Metric: m, Points: points})
	}
	return out, nil
}

// Summary is what a metric did over a period.
type Summary struct {
	Avg float64 `json:"avg"`
	Max float64 `json:"max"`
	// First and Last give the growth.
	First float64 `json:"first"`
	Last  float64 `json:"last"`
}

func (h *history) summary(instance string, from, to, now time.Time) (metrics map[string]Summary, samples int, err error) {
	sums := map[string]average{}
	metrics = map[string]Summary{}
	visit := func(_ int64, values map[string]float64) {
		samples++
		for k, v := range values {
			a := sums[k]
			sums[k] = average{a.sum + v, a.n + 1}
			s, seen := metrics[k]
			if !seen {
				s.First, s.Max = v, v
			}
			s.Last, s.Max = v, math.Max(s.Max, v)
			metrics[k] = s
		}
	}
	err = h.scan(tableFor(from, now), instance, from.Unix(), to.Unix()+1, visit)
	for k, a := range sums {
		s := metrics[k]
		s.Avg = a.sum / a.n
		metrics[k] = s
	}
	return metrics, samples, err
}

// mounts notes when each filesystem was first seen.
func (h *history) mounts(instance string, names []string, now time.Time) (map[string]time.Time, error) {
	for _, name := range names {
		if _, err := h.db.Exec(`INSERT OR IGNORE INTO mounts VALUES (?, ?, ?)`, instance, name, now.Unix()); err != nil {
			return nil, err
		}
	}
	rows, err := h.db.Query(`SELECT mount, seen FROM mounts WHERE instance = ?`, instance)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]time.Time{}
	for rows.Next() {
		var name string
		var seen int64
		if err := rows.Scan(&name, &seen); err != nil {
			return nil, err
		}
		out[name] = time.Unix(seen, 0)
	}
	return out, rows.Err()
}

func (h *history) saveAlert(a Alert) error {
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	_, err = h.db.Exec(`INSERT OR REPLACE INTO alerts VALUES (?, ?, ?, ?)`, a.ID, a.started.Unix(), a.State, raw)
	return err
}

// alerts returns the newest ones, and every one that is still open.
func (h *history) alerts() ([]Alert, error) {
	rows, err := h.db.Query(`SELECT data FROM alerts WHERE state <> 'resolved' OR id IN (SELECT id FROM alerts ORDER BY started DESC LIMIT 1000) ORDER BY started DESC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Alert{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var a Alert
		if json.Unmarshal(raw, &a) == nil {
			a.started, _ = time.Parse(time.RFC3339, a.StartedAt)
			out = append(out, a)
		}
	}
	return out, rows.Err()
}

func (h *history) forget(instance string) {
	for _, table := range []string{"samples", "rollups", "mounts"} {
		_, _ = h.db.Exec(`DELETE FROM `+table+` WHERE instance = ?`, instance)
	}
}

func (h *history) close() { _ = h.db.Close() }
