package servers

import (
	"context"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

const (
	TransferCopy   = "copy"
	TransferDelete = "delete"

	TransferWaiting   = "waiting"
	TransferRunning   = "running"
	TransferPaused    = "paused"
	TransferSucceeded = "succeeded"
	TransferFailed    = "failed"
	TransferCancelled = "cancelled"

	// What to do with files that already exist. Unset, one is an error.
	ConflictReplace = "replace"
	ConflictSkip    = "skip"
	// ConflictRename copies under a free name. It is settled at the start, so a
	// running transfer never has it.
	ConflictRename = "rename"

	// A server allows some ten channels per connection, shells and checks
	// included, and each transfer takes one or two.
	maxRunningTransfers = 3
	filesAtOnce         = 4
	blockSize           = 1 << 20
	maxTransfers        = 50
	maxProblems         = 20
	// More picked items than this are only shown as a whole.
	maxParts          = 200
	transferEmitEvery = 500 * time.Millisecond
	speedSamples      = 10
)

// TransferRequest copies Names from one folder to another. A server ID of ""
// is this computer.
type TransferRequest struct {
	FromID     string   `json:"fromId"`
	FromDir    string   `json:"fromDir"`
	Names      []string `json:"names"`
	ToID       string   `json:"toId"`
	ToDir      string   `json:"toDir"`
	OnConflict string   `json:"onConflict"`
	// As gives picked names another name at the target.
	As map[string]string `json:"as,omitempty"`
	// Archive is the new file of a compression or the new folder of an
	// extraction, in ToDir.
	Archive string `json:"archive,omitempty"`
}

func (r TransferRequest) nameAt(name string) string {
	if as := r.As[name]; as != "" {
		return as
	}
	return name
}

// TransferPart is how far one of several picked items is.
type TransferPart struct {
	Name         string `json:"name"`
	DoneBytes    int64  `json:"doneBytes"`
	TotalBytes   int64  `json:"totalBytes"`
	DoneItems    int    `json:"doneItems"`
	TotalItems   int    `json:"totalItems"`
	SkippedItems int    `json:"skippedItems"`
	// Error is the first thing that went wrong with it.
	Error string `json:"error"`
}

// Transfer is a copy, a deletion or work on an archive, as the frontend shows it.
type Transfer struct {
	ID       string          `json:"id"`
	Kind     string          `json:"kind"`
	Request  TransferRequest `json:"request"`
	FromName string          `json:"fromName"`
	ToName   string          `json:"toName"`
	State    string          `json:"state"`
	// Counting is set until the size of the whole transfer is known.
	Counting bool     `json:"counting"`
	Error    string   `json:"error"`
	Problems []string `json:"problems"`
	// Note is something the user should know about how it is done.
	Note         string `json:"note,omitempty"`
	Current      string `json:"current"`
	DoneBytes    int64  `json:"doneBytes"`
	TotalBytes   int64  `json:"totalBytes"`
	DoneItems    int    `json:"doneItems"`
	TotalItems   int    `json:"totalItems"`
	SkippedItems int    `json:"skippedItems"`
	// CheckedItems are files whose copy has the same SHA-256, SizeOnlyItems those
	// where the target could only tell the size. Both stay 0 without checksums.
	CheckedItems   int   `json:"checkedItems,omitempty"`
	SizeOnlyItems  int   `json:"sizeOnlyItems,omitempty"`
	BytesPerSecond int64 `json:"bytesPerSecond"`
	// SecondsLeft is -1 while unknown.
	SecondsLeft int64  `json:"secondsLeft"`
	StartedAt   string `json:"startedAt"`
	EndedAt     string `json:"endedAt"`
	// Parts follow the picked names of a copy, when there are several.
	Parts []TransferPart `json:"parts,omitempty"`
}

// item is one file, folder or link of a copy. It outlives a failed run, so a
// retry goes on where that one stopped.
type item struct {
	rel string
	// to is where it goes; it differs from rel under a new name.
	to string
	// top is the picked name it belongs to, by position.
	top  int
	info fs.FileInfo
	link string
	done bool
	// made is set on a folder this transfer created, and so may set up.
	made bool
	// part is the unfinished file, of which offset bytes are written.
	part   string
	offset int64
	// sum has read the first summed bytes, when copies are compared.
	sum    hash.Hash
	summed int64
}

type sample struct {
	at    time.Time
	bytes int64
}

type transfer struct {
	emit func(Transfer)
	// from and to are the accounts behind the file links it began with.
	from, to string
	cancel   context.CancelFunc
	ended    chan struct{}

	mu      sync.Mutex
	info    Transfer
	items   []*item
	planned bool
	samples []sample
	failed  int
	first   error
	pausing bool
	// sums reads the checksum of a file at the target; nil when copies are not
	// compared.
	sums func(ctx context.Context, file string) (string, error)
}

func (t *transfer) snapshotLocked() Transfer {
	info := t.info
	info.Problems = append([]string{}, info.Problems...)
	info.Request.Names = append([]string{}, info.Request.Names...)
	info.Parts = slices.Clone(info.Parts)
	return info
}

func (t *transfer) snapshot() Transfer {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snapshotLocked()
}

func (t *transfer) update(fn func(*Transfer)) {
	t.mu.Lock()
	defer t.mu.Unlock()
	fn(&t.info)
}

type progress struct {
	doneBytes, totalBytes          int64
	doneItems, totalItems, skipped int
}

// add counts for the whole transfer and for the picked item at top.
func (t *transfer) add(top int, p progress) {
	t.update(func(i *Transfer) {
		i.DoneBytes += p.doneBytes
		i.TotalBytes += p.totalBytes
		i.DoneItems += p.doneItems
		i.TotalItems += p.totalItems
		i.SkippedItems += p.skipped
		if top < len(i.Parts) {
			part := &i.Parts[top]
			part.DoneBytes += p.doneBytes
			part.TotalBytes += p.totalBytes
			part.DoneItems += p.doneItems
			part.TotalItems += p.totalItems
			part.SkippedItems += p.skipped
		}
	})
}

func (t *transfer) active() bool {
	state := t.snapshot().State
	return state == TransferRunning || state == TransferWaiting
}

// tick works out the speed over the last few seconds and reports.
func (t *transfer) tick() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.info.State != TransferRunning {
		return
	}
	current := sample{time.Now(), t.info.DoneBytes}
	t.samples = append(t.samples, current)
	if len(t.samples) > speedSamples {
		t.samples = t.samples[1:]
	}
	t.info.BytesPerSecond, t.info.SecondsLeft = 0, -1
	oldest := t.samples[0]
	if took := current.at.Sub(oldest.at).Seconds(); took > 0 && current.bytes > oldest.bytes {
		t.info.BytesPerSecond = int64(float64(current.bytes-oldest.bytes) / took)
	}
	if t.info.BytesPerSecond > 0 && !t.info.Counting {
		t.info.SecondsLeft = max(0, t.info.TotalBytes-t.info.DoneBytes) / t.info.BytesPerSecond
	}
	t.emit(t.snapshotLocked())
}

// problem notes that one item failed. The others go on.
func (t *transfer) problem(rel string, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	err = fileProblem(err)
	if t.failed++; t.first == nil {
		t.first = fmt.Errorf("%s: %w", rel, err)
	}
	if len(t.info.Problems) < maxProblems {
		t.info.Problems = append(t.info.Problems, fmt.Sprintf("%s: %s", rel, err))
	}
	picked, _, _ := strings.Cut(rel, "/")
	for i := range t.info.Parts {
		if part := &t.info.Parts[i]; part.Name == picked && part.Error == "" {
			part.Error = err.Error()
		}
	}
}

func (t *transfer) finish(ctx context.Context, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.info.EndedAt, t.info.Current, t.info.BytesPerSecond, t.info.SecondsLeft = now(), "", 0, -1
	t.info.Counting = false
	switch {
	case ctx.Err() != nil && t.pausing:
		t.info.State, t.info.EndedAt = TransferPaused, ""
	case ctx.Err() != nil:
		t.info.State = TransferCancelled
	case err != nil:
		t.info.State, t.info.Error = TransferFailed, fileProblem(err).Error()
	case t.failed == 1:
		t.info.State, t.info.Error = TransferFailed, t.first.Error()
	case t.failed > 1:
		t.info.State, t.info.Error = TransferFailed, fmt.Sprintf("%d items failed. %s", t.failed, t.first)
	default:
		t.info.State = TransferSucceeded
	}
	t.emit(t.snapshotLocked())
}

// SetTransferCallback registers cb for progress and results. It must not block.
func (m *Manager) SetTransferCallback(cb func(Transfer)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onTransfer = cb
}

func (m *Manager) allTransfers() []*transfer {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.transfers)
}

// Transfers lists this session's transfers, newest first.
func (m *Manager) Transfers() []Transfer {
	all := m.allTransfers()
	out := make([]Transfer, 0, len(all))
	for _, t := range slices.Backward(all) {
		out = append(out, t.snapshot())
	}
	return out
}

func (m *Manager) transferring(serverID string) bool {
	return slices.ContainsFunc(m.allTransfers(), func(t *transfer) bool {
		r := t.snapshot().Request
		return (r.FromID == serverID || r.ToID == serverID) && t.active()
	})
}

func (m *Manager) placeName(id string) (string, error) {
	if id == "" {
		return "This computer", nil
	}
	if _, server, ok := strings.Cut(id, ":"); ok && isLinkID(id) {
		id = server
	}
	s, err := m.server(id)
	return s.Name, err
}

// checkRequest settles both folders and refuses a copy onto or into itself.
func (m *Manager) checkRequest(ctx context.Context, r TransferRequest) (TransferRequest, error) {
	if len(r.Names) == 0 {
		return r, errors.New("nothing is selected")
	}
	if r.FromID == "" && r.ToID == "" {
		return r, errors.New("one side must be a server")
	}
	if r.ToID != "" {
		if err := m.assertWritable(); err != nil {
			return r, err
		}
	}
	for _, name := range r.Names {
		if err := checkName(name); err != nil {
			return r, err
		}
	}
	targets := map[string]bool{}
	for _, name := range r.Names {
		to := r.nameAt(name)
		if err := checkName(to); err != nil {
			return r, err
		}
		if targets[to] {
			return r, fmt.Errorf("two items would be called %s", to)
		}
		targets[to] = true
	}
	for _, side := range []struct {
		id  string
		dir *string
	}{{r.FromID, &r.FromDir}, {r.ToID, &r.ToDir}} {
		if side.id == "" {
			if !filepath.IsAbs(*side.dir) {
				return r, errors.New("this is not a full path")
			}
			continue
		}
		real, err := m.resolveDir(ctx, side.id, *side.dir)
		if err != nil {
			return r, fmt.Errorf("%s: %w", *side.dir, err)
		}
		*side.dir = real
	}
	if r.FromID == r.ToID {
		if r.FromDir == r.ToDir {
			return r, errors.New("both panels show the same folder")
		}
		for _, name := range r.Names {
			if from := path.Join(r.FromDir, name); r.ToDir == from || strings.HasPrefix(r.ToDir, from+"/") {
				return r, fmt.Errorf("%s cannot be copied into itself", name)
			}
		}
	}
	return r, nil
}

func (m *Manager) resolveDir(ctx context.Context, id, dir string) (string, error) {
	o, err := m.other(id)
	if err != nil {
		return "", err
	}
	if o != nil {
		return o.resolve(dir)
	}
	return withFiles(ctx, m, id, func(c *sftp.Client) (string, error) { return resolve(c, dir) })
}

// TransferConflicts lists the names already taken where the items would go.
func (m *Manager) TransferConflicts(ctx context.Context, r TransferRequest) ([]string, error) {
	r, err := m.checkRequest(ctx, r)
	if err != nil {
		return []string{}, err
	}
	to, err := m.openTarget(ctx, r.ToID, r.ToDir)
	if err != nil {
		return []string{}, err
	}
	defer to.Close()
	taken, err := takenNames(to, r)
	names := []string{}
	for i, name := range r.Names {
		if taken[i] {
			names = append(names, r.nameAt(name))
		}
	}
	return names, err
}

// takenNames tells for each picked item whether its name exists at the target.
func takenNames(to target, r TransferRequest) ([]bool, error) {
	taken := make([]bool, len(r.Names))
	errs := make([]error, len(r.Names))
	each(len(r.Names), 16, func(i int) {
		_, err := to.Lstat(r.nameAt(r.Names[i]))
		if taken[i] = err == nil; !taken[i] && !errors.Is(err, fs.ErrNotExist) {
			errs[i] = fileProblem(err)
		}
	})
	return taken, errors.Join(errs...)
}

// maxRenameTries ends the search for a free name on a server that says yes to
// every name.
const maxRenameTries = 1000

// renameTaken gives every item whose name is taken a free one: notes-2.txt.
func (m *Manager) renameTaken(ctx context.Context, r TransferRequest) (TransferRequest, error) {
	to, err := m.openTarget(ctx, r.ToID, r.ToDir)
	if err != nil {
		return r, err
	}
	defer to.Close()
	taken, err := takenNames(to, r)
	if err != nil {
		return r, err
	}
	used, as := map[string]bool{}, map[string]string{}
	for _, name := range r.Names {
		used[r.nameAt(name)] = true
		if r.nameAt(name) != name {
			as[name] = r.nameAt(name)
		}
	}
	for i, name := range r.Names {
		if !taken[i] {
			continue
		}
		base, ext := splitName(r.nameAt(name))
		for n := 2; ; n++ {
			if n > maxRenameTries {
				return r, fmt.Errorf("no free name was found for %s", name)
			}
			free := fmt.Sprintf("%s-%d%s", base, n, ext)
			if used[free] {
				continue
			}
			_, err := to.Lstat(free)
			if errors.Is(err, fs.ErrNotExist) {
				used[free], as[name] = true, free
				break
			}
			if err != nil {
				return r, fileProblem(err)
			}
		}
	}
	r.As, r.OnConflict = as, ""
	return r, nil
}

// splitName cuts a name before its extension: .env has none, a.tar.gz has two.
func splitName(name string) (base, ext string) {
	ext = path.Ext(name)
	base = strings.TrimSuffix(name, ext)
	if strings.Trim(base, ".") == "" {
		return name, ""
	}
	if inner := path.Ext(base); inner == ".tar" && base != inner {
		return strings.TrimSuffix(base, inner), inner + ext
	}
	return base, ext
}

// each runs fn for 0 to n-1, a few at a time.
func each(n, atOnce int, fn func(i int)) {
	var wg sync.WaitGroup
	next := make(chan int)
	for range min(n, atOnce) {
		wg.Go(func() {
			for i := range next {
				fn(i)
			}
		})
	}
	for i := range n {
		next <- i
	}
	close(next)
	wg.Wait()
}

// StartTransfer copies in the background; progress goes to the callback.
func (m *Manager) StartTransfer(ctx context.Context, r TransferRequest) (Transfer, error) {
	r, err := m.checkRequest(ctx, r)
	if err != nil {
		return Transfer{}, err
	}
	if r.OnConflict == ConflictRename {
		if r, err = m.renameTaken(ctx, r); err != nil {
			return Transfer{}, err
		}
	}
	return m.addTransfer(ctx, TransferCopy, r)
}

// DeleteFiles deletes in the background. Links are deleted, never followed.
func (m *Manager) DeleteFiles(ctx context.Context, id, dir string, names []string) (Transfer, error) {
	if err := m.assertWritable(); err != nil {
		return Transfer{}, err
	}
	if len(names) == 0 {
		return Transfer{}, errors.New("nothing is selected")
	}
	o, err := m.other(id)
	if err != nil {
		return Transfer{}, err
	}
	if o != nil {
		for _, name := range names {
			if _, err := otherChild(o, dir, name); err != nil {
				return Transfer{}, err
			}
			if err := protects(o, dir, name); err != nil {
				return Transfer{}, err
			}
		}
		return m.addTransfer(ctx, TransferDelete, TransferRequest{FromID: id, FromDir: dir, Names: names})
	}
	for _, name := range names {
		if _, err := childOf(dir, name); err != nil {
			return Transfer{}, err
		}
	}
	_, err = withFiles(ctx, m, id, func(c *sftp.Client) (struct{}, error) {
		for _, name := range names {
			if err := checkRemovable(c, dir, name); err != nil {
				return struct{}{}, err
			}
		}
		return struct{}{}, nil
	})
	if err != nil {
		return Transfer{}, err
	}
	return m.addTransfer(ctx, TransferDelete, TransferRequest{FromID: id, FromDir: dir, Names: names})
}

func (m *Manager) addTransfer(ctx context.Context, kind string, r TransferRequest) (Transfer, error) {
	from, err := m.placeName(r.FromID)
	if err != nil {
		return Transfer{}, err
	}
	to := ""
	if kind != TransferDelete {
		if to, err = m.placeName(r.ToID); err != nil {
			return Transfer{}, err
		}
	}
	t := &transfer{from: m.account(r.FromID), to: m.account(r.ToID), info: Transfer{
		ID: newID(), Kind: kind, Request: r, FromName: from, ToName: to,
		State: TransferWaiting, SecondsLeft: -1, StartedAt: now(),
	}}
	if kind == TransferCopy && len(r.Names) > 1 && len(r.Names) <= maxParts {
		for _, name := range r.Names {
			t.info.Parts = append(t.info.Parts, TransferPart{Name: name})
		}
	}
	m.mu.Lock()
	if kind == TransferCopy {
		for _, o := range m.transfers {
			if name := o.copying(r); name != "" {
				m.mu.Unlock()
				return Transfer{}, fmt.Errorf("%s is already being copied there", name)
			}
		}
	}
	if t.emit = m.onTransfer; t.emit == nil {
		t.emit = func(Transfer) {}
	}
	m.transfers = append(m.transfers, t)
	for i := 0; len(m.transfers) > maxTransfers && i < len(m.transfers); {
		// One that failed halfway may still be retried.
		if s := m.transfers[i].snapshot().State; s != TransferSucceeded && s != TransferCancelled {
			i++
			continue
		}
		m.transfers = slices.Delete(m.transfers, i, i+1)
	}
	m.mu.Unlock()
	return m.launch(ctx, t), nil
}

// copying names an item of r that t is copying to the same place right now.
func (t *transfer) copying(r TransferRequest) string {
	info := t.snapshot()
	o := info.Request
	if info.Kind != TransferCopy || info.State != TransferRunning && info.State != TransferWaiting ||
		o.FromID != r.FromID || o.FromDir != r.FromDir || o.ToID != r.ToID || o.ToDir != r.ToDir {
		return ""
	}
	for _, name := range r.Names {
		if slices.Contains(o.Names, name) && o.nameAt(name) == r.nameAt(name) {
			return name
		}
	}
	return ""
}

// launch starts t, which must be waiting.
func (m *Manager) launch(ctx context.Context, t *transfer) Transfer {
	ctx, cancel := context.WithCancel(ctx)
	ended := make(chan struct{})
	t.mu.Lock()
	t.cancel, t.ended = cancel, ended
	info := t.snapshotLocked()
	t.mu.Unlock()
	go func() {
		defer close(ended)
		defer cancel()
		if m.transferSlots.enter(ctx) != nil {
			t.finish(ctx, nil)
			return
		}
		defer m.transferSlots.leave()
		t.update(func(i *Transfer) { i.State = TransferRunning })
		stop := make(chan struct{})
		go func() {
			tick := time.NewTicker(transferEmitEvery)
			defer tick.Stop()
			t.tick()
			for {
				select {
				case <-tick.C:
					t.tick()
				case <-stop:
					return
				}
			}
		}()
		var err error
		switch info.Kind {
		case TransferDelete:
			err = m.runDelete(ctx, t, info.Request)
		case TransferCompress, TransferExtract:
			err = m.runArchive(ctx, t, info.Kind, info.Request)
		default:
			err = m.runCopy(ctx, t, info.Request)
		}
		close(stop)
		t.mu.Lock()
		pausing := t.pausing
		t.mu.Unlock()
		if ctx.Err() != nil && !pausing {
			m.dropParts(t)
		}
		t.finish(ctx, err)
	}()
	return info
}

func (m *Manager) findTransfer(id string) (*transfer, error) {
	for _, t := range m.allTransfers() {
		if t.snapshot().ID == id {
			return t, nil
		}
	}
	return nil, errors.New("this transfer is no longer in the list")
}

func (m *Manager) CancelTransfer(id string) error {
	t, err := m.findTransfer(id)
	if err != nil {
		return err
	}
	t.mu.Lock()
	if t.info.State != TransferPaused {
		// A pause that has not taken effect yet becomes a cancel.
		t.pausing = false
		t.cancel()
		t.mu.Unlock()
		return nil
	}
	t.info.State, t.info.EndedAt, t.pausing = TransferCancelled, now(), false
	t.emit(t.snapshotLocked())
	t.mu.Unlock()
	go m.dropParts(t)
	return nil
}

// PauseTransfer stops a copy and keeps what it has written, for RetryTransfer
// to go on from.
func (m *Manager) PauseTransfer(id string) error {
	t, err := m.findTransfer(id)
	if err != nil {
		return err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.info.Kind != TransferCopy {
		return errors.New("only copies can be paused")
	}
	if t.info.State != TransferRunning && t.info.State != TransferWaiting {
		return errors.New("this transfer is not running")
	}
	t.pausing = true
	t.cancel()
	return nil
}

// stopTransfersOf ends what runs over a file link and waits a moment for it.
// Copies are paused, so they can go on once the link is back.
func (m *Manager) stopTransfersOf(id string) {
	var stopped []chan struct{}
	for _, t := range m.allTransfers() {
		r := t.snapshot().Request
		if r.FromID != id && r.ToID != id {
			continue
		}
		t.mu.Lock()
		if running := t.info.State == TransferRunning || t.info.State == TransferWaiting; running && t.cancel != nil {
			t.pausing = t.info.Kind == TransferCopy
			t.cancel()
			stopped = append(stopped, t.ended)
		}
		t.mu.Unlock()
	}
	deadline := time.After(3 * time.Second)
	for _, ended := range stopped {
		select {
		case <-ended:
		case <-deadline:
			return
		}
	}
}

// RetryTransfer goes on with what a failed, cancelled or paused transfer left undone.
func (m *Manager) RetryTransfer(ctx context.Context, id string) (Transfer, error) {
	t, err := m.findTransfer(id)
	if err != nil {
		return Transfer{}, err
	}
	r := t.snapshot().Request
	if r.ToID != "" || t.snapshot().Kind != TransferCopy {
		if err := m.assertWritable(); err != nil {
			return Transfer{}, err
		}
	}
	for _, server := range []string{r.FromID, r.ToID} {
		if server == "" {
			continue
		}
		if o, err := m.other(server); err != nil {
			return Transfer{}, err
		} else if o != nil {
			continue
		}
		if _, _, err := m.liveClient(server); err != nil {
			return Transfer{}, err
		}
	}
	if t.from != m.account(r.FromID) || t.to != m.account(r.ToID) {
		return Transfer{}, errors.New("this transfer began with another account; start it again")
	}
	t.mu.Lock()
	if t.info.State != TransferFailed && t.info.State != TransferCancelled && t.info.State != TransferPaused {
		t.mu.Unlock()
		return Transfer{}, errors.New("this transfer is not finished")
	}
	t.info.State, t.info.Error, t.info.EndedAt, t.info.Problems = TransferWaiting, "", "", nil
	for i := range t.info.Parts {
		t.info.Parts[i].Error = ""
	}
	t.samples, t.failed, t.first, t.pausing = nil, 0, nil, false
	t.mu.Unlock()
	return m.launch(ctx, t), nil
}

// RemoveTransfer takes a finished transfer off the list, with the unfinished
// files it kept for a retry.
func (m *Manager) RemoveTransfer(id string) error {
	t, err := m.findTransfer(id)
	if err != nil {
		return err
	}
	if t.active() {
		return errors.New("this transfer is still running; cancel it first")
	}
	m.mu.Lock()
	m.transfers = slices.DeleteFunc(m.transfers, func(o *transfer) bool { return o == t })
	m.mu.Unlock()
	go m.dropParts(t)
	return nil
}

// stopTransfers cancels everything and gives it a moment to clean up.
func (m *Manager) stopTransfers() {
	deadline := time.After(3 * time.Second)
	all := slices.DeleteFunc(m.allTransfers(), func(t *transfer) bool {
		return !t.active() && t.snapshot().State != TransferPaused
	})
	for _, t := range all {
		t.mu.Lock()
		if t.info.State == TransferPaused {
			// Nothing is left to go on with it, so its unfinished files go too.
			ended := make(chan struct{})
			t.ended = ended
			go func() { defer close(ended); m.dropParts(t) }()
		} else {
			t.pausing = false
			t.cancel()
		}
		t.mu.Unlock()
	}
	for _, t := range all {
		t.mu.Lock()
		ended := t.ended
		t.mu.Unlock()
		select {
		case <-ended:
		case <-deadline:
			return
		}
	}
}

// dropParts deletes the unfinished files t left at its target, if it can still
// be reached.
func (m *Manager) dropParts(t *transfer) {
	var left []*item
	for _, it := range t.items {
		if it.part != "" {
			left = append(left, it)
		}
	}
	if len(left) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), filesTimeout)
	defer cancel()
	r := t.snapshot().Request
	to, err := m.openTarget(ctx, r.ToID, r.ToDir)
	if err != nil {
		return
	}
	defer to.Close()
	for _, it := range left {
		t.discard(to, it)
	}
}

func (t *transfer) discard(to target, it *item) {
	if err := to.Remove(it.part); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return
	}
	t.add(it.top, progress{doneBytes: -it.offset})
	it.part, it.offset = "", 0
}

func (m *Manager) runCopy(ctx context.Context, t *transfer, r TransferRequest) error {
	from, err := m.openSource(ctx, r.FromID, r.FromDir)
	if err != nil {
		return err
	}
	defer from.Close()
	var to target
	if remote, ok := from.(remotePlace); ok && m.sums != nil && r.FromID == r.ToID {
		// One channel does for both sides.
		to = remotePlace{remote.c, r.ToDir}
	} else if to, err = m.openTarget(ctx, r.ToID, r.ToDir); err != nil {
		return err
	}
	defer to.Close()
	if m.sums != nil {
		t.sums = func(context.Context, string) (string, error) { return "", errNoSums }
		if r.ToID != "" {
			if client, _, err := m.liveClient(r.ToID); err == nil {
				t.sums = m.sums.shell(client).sum
			}
		}
	}
	ctx, abort := context.WithCancelCause(ctx)
	defer abort(nil)
	// The library's calls take no context; closing its channel ends them.
	defer context.AfterFunc(ctx, func() { _ = from.Close(); _ = to.Close() })()

	if !t.planned {
		// A plan with gaps is made again, keeping what was already copied.
		before := map[string]*item{}
		for _, it := range t.items {
			before[it.rel] = it
		}
		t.items = nil
		t.update(func(i *Transfer) {
			i.Counting, i.TotalBytes, i.TotalItems, i.SkippedItems = true, 0, 0, 0
			for n := range i.Parts {
				part := &i.Parts[n]
				part.TotalBytes, part.TotalItems, part.SkippedItems = 0, 0, 0
			}
		})
		if err := t.plan(ctx, from, r, before); err != nil {
			return errors.Join(context.Cause(ctx), err)
		}
		t.planned = t.failed == 0
		t.update(func(i *Transfer) { i.Counting = false })
	}

	if err := t.checkRoom(to, r); err != nil {
		return err
	}

	// attempt runs one item. A lost connection ends the transfer; anything
	// else is that item's problem alone.
	attempt := func(it *item, fn func() error) {
		if it.done || ctx.Err() != nil {
			return
		}
		t.update(func(i *Transfer) { i.Current = it.rel })
		err := fn()
		switch {
		case err == nil:
			it.done = true
			t.add(it.top, progress{doneItems: 1})
		case ctx.Err() != nil:
		case isLost(err):
			abort(errConnectionLost)
		default:
			if remote, ok := to.(remotePlace); ok {
				err = explain(remote.c, remote.dir, err)
			}
			t.problem(it.rel, err)
		}
	}
	var files []*item
	for _, it := range t.items {
		if it.made {
			// An earlier run left it with its final mode, which may forbid writing.
			_ = to.Chmod(it.to, 0o700)
		}
		switch {
		case it.info.IsDir():
			attempt(it, func() error { return t.makeDir(to, it) })
		default:
			files = append(files, it)
		}
	}
	each(len(files), filesAtOnce, func(i int) {
		it := files[i]
		attempt(it, func() error {
			if it.link != "" {
				return t.copyLink(to, it, r.OnConflict)
			}
			return t.copyFile(ctx, from, to, it, r.OnConflict)
		})
	})
	if err := context.Cause(ctx); err != nil {
		return err
	}
	// Writing into a folder changes its time, and its mode may forbid writing,
	// so both come last, the innermost first.
	for _, it := range slices.Backward(t.items) {
		if it.made {
			setTime(to, it.to, it.info)
			_ = to.Chmod(it.to, it.info.Mode().Perm())
		}
	}
	return nil
}

// plan lists everything there is to copy. The names the user picked are
// followed when they are links; a link further down is copied as a link.
func (t *transfer) plan(ctx context.Context, from source, r TransferRequest, before map[string]*item) error {
	top := 0
	add := func(it *item) {
		if known := before[it.rel]; known != nil {
			if it.info.IsDir() {
				known.info = it.info
			}
			it = known
		}
		it.top, it.to = top, r.nameAt(r.Names[top])+strings.TrimPrefix(it.rel, r.Names[top])
		t.items = append(t.items, it)
		counted := progress{totalItems: 1}
		if it.link == "" && !it.info.IsDir() {
			counted.totalBytes = it.info.Size()
		}
		t.add(top, counted)
	}
	var walk func(rel string, info fs.FileInfo) error
	walk = func(rel string, info fs.FileInfo) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		switch {
		case info.Mode().IsRegular():
			add(&item{rel: rel, info: info})
			return nil
		case info.Mode()&fs.ModeSymlink != 0:
			link, err := from.Readlink(rel)
			if err != nil {
				return t.tolerate(rel, err)
			}
			add(&item{rel: rel, info: info, link: link})
			return nil
		case !info.IsDir():
			t.add(top, progress{skipped: 1})
			t.update(func(i *Transfer) {
				if len(i.Problems) < maxProblems {
					i.Problems = append(i.Problems, rel+": skipped, it is a pipe, socket or device")
				}
			})
			return nil
		}
		add(&item{rel: rel, info: info})
		children, err := from.ReadDir(rel)
		if err != nil {
			return t.tolerate(rel, err)
		}
		for _, child := range children {
			if err := checkName(child.Name()); err != nil {
				t.problem(rel, err)
				continue
			}
			if err := walk(path.Join(rel, child.Name()), child); err != nil {
				return err
			}
		}
		return nil
	}
	for i, name := range r.Names {
		top = i
		info, err := from.Stat(name)
		if err == nil {
			err = walk(name, info)
		} else {
			err = t.tolerate(name, err)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (t *transfer) tolerate(rel string, err error) error {
	if isLost(err) {
		return err
	}
	t.problem(rel, err)
	return nil
}

func (t *transfer) makeDir(to target, it *item) error {
	info, err := to.Stat(it.to)
	switch {
	case err == nil && info.IsDir():
		return nil
	case err == nil:
		return errors.New("a file with this name is in the way")
	case !errors.Is(err, fs.ErrNotExist):
		return err
	}
	if err := to.Mkdir(it.to); err != nil {
		return err
	}
	it.made = true
	// Nobody else reads a private folder while it is being filled.
	return to.Chmod(it.to, 0o700)
}

// settle decides whether it may be written at its place. The user has been
// asked about the names they picked; what turns up since is not overwritten.
func (t *transfer) settle(to target, it *item, onConflict string) (write, replace bool, err error) {
	info, err := to.Lstat(it.to)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return true, false, nil
	case err != nil:
		return false, false, err
	case onConflict == ConflictSkip:
		t.add(it.top, progress{skipped: 1})
		return false, false, nil
	case info.IsDir():
		return false, false, errors.New("a folder with this name is in the way")
	case onConflict != ConflictReplace:
		return false, false, errors.New("it already exists")
	}
	return true, true, nil
}

func (t *transfer) copyLink(to target, it *item, onConflict string) error {
	write, replace, err := t.settle(to, it, onConflict)
	if err != nil || !write {
		return err
	}
	if replace {
		if err := to.Remove(it.to); err != nil {
			return err
		}
	}
	return to.Symlink(it.link, it.to)
}

// copyFile writes next to the final name and moves the file there once it is
// whole, so an interrupted copy never leaves half a file under that name or
// damages the one it was to replace.
func (t *transfer) copyFile(ctx context.Context, from source, to target, it *item, onConflict string) (err error) {
	write, replace, err := t.settle(to, it, onConflict)
	if err != nil {
		return err
	}
	if !write {
		t.add(it.top, progress{doneBytes: it.info.Size()})
		return nil
	}
	info, err := from.Stat(it.rel)
	if err != nil {
		return err
	}
	src, err := from.Open(it.rel)
	if err != nil {
		return err
	}
	defer src.Close()
	if it.part != "" {
		part, err := to.Lstat(it.part)
		same := info.Size() == it.info.Size() && info.ModTime().Equal(it.info.ModTime())
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if _, partial := to.(interface{ Partial() }); err == nil && same && partial && part.Size() < it.offset {
			// The end of what was sent never arrived.
			t.add(it.top, progress{doneBytes: part.Size() - it.offset})
			it.offset = part.Size()
		}
		if err != nil || !same || part.Size() < it.offset {
			if t.discard(to, it); it.part != "" {
				return errors.New("the unfinished copy could not be deleted")
			}
		}
	}
	t.add(it.top, progress{totalBytes: info.Size() - it.info.Size()})
	it.info = info

	resume := it.part != ""
	if !resume {
		it.part = path.Join(path.Dir(it.to), ".nemesis-"+newID()+".part")
	}
	dst, err := to.OpenPart(it.part, resume)
	if err != nil {
		if !resume && !isLost(err) {
			it.part = ""
		}
		return err
	}
	defer func() {
		// Kept only when the connection broke: that is what a retry resumes.
		// It is deleted elsewhere after a cancel.
		if err != nil && !isLost(err) && ctx.Err() == nil {
			// Before the unfinished file gives its room back.
			if remote, ok := to.(remotePlace); ok {
				err = explain(remote.c, remote.dir, err)
			}
			t.discard(to, it)
		}
	}()
	if !resume {
		// The file may be private; its mode comes with the finished copy.
		if err := to.Chmod(it.part, 0o600); err != nil {
			_ = dst.Close()
			return err
		}
	}
	if t.sums != nil {
		err = it.startSum(ctx, src)
	}
	if err == nil {
		err = t.pump(ctx, src, dst, it)
	}
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	written, err := to.Lstat(it.part)
	if err != nil {
		return err
	}
	// A part longer than the copy is what blocks after the last good one left.
	if written.Size() != it.offset {
		return fmt.Errorf("the copy is %d bytes instead of %d", written.Size(), it.offset)
	}
	checked := false
	if t.sums != nil {
		t.update(func(i *Transfer) { i.Current = "Checking " + it.rel })
		if checked, err = t.check(ctx, to, it); err != nil {
			return err
		}
	}
	// Where the target allows: some file systems know neither.
	setTime(to, it.part, info)
	_ = to.Chmod(it.part, info.Mode().Perm())
	if replace {
		err = to.Replace(it.part, it.to)
	} else {
		err = to.Place(it.part, it.to)
	}
	if err != nil {
		return err
	}
	it.part = ""
	if t.sums != nil {
		t.update(func(i *Transfer) {
			if checked {
				i.CheckedItems++
			} else {
				i.SizeOnlyItems++
			}
		})
	}
	return nil
}

// setTime leaves the time alone where the source did not say one.
func setTime(to target, rel string, info fs.FileInfo) {
	if !info.ModTime().IsZero() {
		_ = to.Chtimes(rel, info.ModTime())
	}
}

type block struct {
	data []byte
	err  error
}

// pump copies from it.offset on, reading one block ahead of the writes. The
// offset only moves once a whole block is written, so it is safe to resume at.
func (t *transfer) pump(ctx context.Context, src io.ReaderAt, dst io.WriterAt, it *item) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	blocks := make(chan block, 1)
	// The reader may outlive this call, and it is written to again by a retry.
	start, size := it.offset, it.info.Size()
	go func() {
		defer close(blocks)
		for at := start; ; {
			// One more than what is left, so the same read finds the end.
			data := make([]byte, max(4<<10, min(blockSize, size-at+1)))
			n, err := src.ReadAt(data, at)
			at += int64(n)
			select {
			case blocks <- block{data[:n], err}:
			case <-ctx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case b := <-blocks:
			if len(b.data) > 0 {
				if _, err := dst.WriteAt(b.data, it.offset); err != nil {
					return err
				}
				it.offset += int64(len(b.data))
				if t.sums != nil {
					it.sum.Write(b.data)
					it.summed = it.offset
				}
				t.add(it.top, progress{doneBytes: int64(len(b.data))})
			}
			if errors.Is(b.err, io.EOF) {
				return nil
			}
			if b.err != nil {
				return b.err
			}
		}
	}
}

func (m *Manager) runDelete(ctx context.Context, t *transfer, r TransferRequest) error {
	place, err := m.openEraser(ctx, r.FromID, r.FromDir)
	if err != nil {
		return err
	}
	defer place.Close()
	ctx, abort := context.WithCancelCause(ctx)
	defer abort(nil)
	defer context.AfterFunc(ctx, func() { _ = place.Close() })()

	// remove reports whether rel is gone.
	var remove func(rel string, info fs.FileInfo) bool
	remove = func(rel string, info fs.FileInfo) bool {
		if ctx.Err() != nil {
			return false
		}
		t.update(func(i *Transfer) { i.Current = rel })
		var err error
		if info.IsDir() {
			var children []fs.FileInfo
			if children, err = place.ReadDir(rel); err == nil {
				if !removeAll(children, func(child fs.FileInfo) bool {
					if err := checkName(child.Name()); err != nil {
						t.problem(rel, err)
						return false
					}
					return remove(path.Join(rel, child.Name()), child)
				}) {
					// The reason is already noted on what is still in it.
					return false
				}
				err = place.RemoveDir(rel)
			}
		} else {
			err = place.Remove(rel)
		}
		switch {
		case err == nil, errors.Is(err, fs.ErrNotExist):
			t.update(func(i *Transfer) { i.DoneItems++ })
			return true
		case ctx.Err() != nil:
		case isLost(err):
			abort(errConnectionLost)
		default:
			if remote, ok := place.(remotePlace); ok {
				err = explain(remote.c, remote.dir, err)
			}
			t.problem(rel, err)
		}
		return false
	}
	for _, name := range r.Names {
		info, err := place.Lstat(name)
		switch {
		case err == nil:
			remove(name, info)
		case errors.Is(err, fs.ErrNotExist):
		case isLost(err):
			abort(errConnectionLost)
		default:
			t.problem(name, err)
		}
	}
	return context.Cause(ctx)
}

// removeAll deletes the files among children several at a time and then goes
// into the folders, and reports whether everything is gone.
func removeAll(children []fs.FileInfo, remove func(fs.FileInfo) bool) bool {
	var files, dirs []fs.FileInfo
	for _, child := range children {
		if child.IsDir() {
			dirs = append(dirs, child)
		} else {
			files = append(files, child)
		}
	}
	gone := make([]bool, len(files))
	each(len(files), 16, func(i int) { gone[i] = remove(files[i]) })
	all := !slices.Contains(gone, false)
	for _, dir := range dirs {
		all = remove(dir) && all
	}
	return all
}
