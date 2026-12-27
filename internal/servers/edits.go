package servers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

// A file of a server that is open in an application of this computer. The
// application gets a private copy; what is saved there is uploaded.

const (
	EditSynced       = "synced"
	EditChanged      = "changed"
	EditUploading    = "uploading"
	EditFailed       = "failed"
	EditConflict     = "conflict"
	EditDisconnected = "disconnected"
	// EditClosed is only sent, for an edit that is no longer in the list.
	EditClosed = "closed"

	// maxEditUnasked is how large a file may be without asking first.
	maxEditUnasked = 20 << 20
	editTries      = 3
	// editAlive is how long another running Nemesis may stay silent before its
	// edits count as left behind.
	editAlive = 30 * time.Second
)

var (
	errEditLarge    = errors.New("this file is larger than 20 MB")
	errEditConflict = errors.New("the file was changed on the server meanwhile")
	errEditGone     = errors.New("this file is no longer open")
)

// Edit is a server file open in an application.
type Edit struct {
	ID       string `json:"id"`
	LinkID   string `json:"linkId"`
	ServerID string `json:"serverId"`
	Server   string `json:"server"`
	// File is on the server, and Local its copy on this computer.
	File    string `json:"file"`
	Local   string `json:"local"`
	AppID   string `json:"appId"`
	AppName string `json:"appName"`
	State   string `json:"state"`
	Problem string `json:"problem"`
	// Left is set on what an earlier run could not upload. That waits for the
	// user, or for the file to be saved again.
	Left       bool   `json:"left"`
	LastSaved  string `json:"lastSaved"`
	LastSynced string `json:"lastSynced"`
	Revision   int64  `json:"revision"`
}

// Pending is set while the copy holds something the server does not have.
func (e Edit) Pending() bool { return e.State != EditSynced && e.State != EditClosed }

// remoteFile is what a file on the server was like. Size and time tell a change
// cheaply, the hash for certain.
type remoteFile struct {
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
	Hash     string    `json:"hash"`
	Missing  bool      `json:"missing"`
}

// savedEdit is what lies beside the copy, so that a crash loses nothing.
type savedEdit struct {
	Edit    Edit       `json:"edit"`
	Account string     `json:"account"`
	Base    remoteFile `json:"base"`
	// Torn is set while the upload file is being written to the server.
	Torn bool `json:"torn"`
}

type edit struct {
	dir string
	// busy is held by whoever works on the copy or the server's file.
	busy sync.Mutex

	mu    sync.Mutex
	saved savedEdit
	// seen is the server's file as it was in the conflict the user is shown.
	seen    remoteFile
	replace bool
	// want is set when the copy is to be uploaded as soon as that is possible.
	want   bool
	closed bool

	// Only used with busy held.
	size    int64
	time    time.Time
	settled bool
	hash    string
	missed  int

	kick chan struct{}
	stop context.CancelFunc
	done chan struct{}
}

func (e *edit) snapshot() Edit {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.saved.Edit
}

// SetEditCallback registers cb to hear how edits change. It must not block.
func (m *Manager) SetEditCallback(cb func(Edit)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onEdit = cb
}

func (m *Manager) allEdits() []*edit {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.edits)
}

func (m *Manager) Edits() []Edit {
	out := []Edit{}
	for _, e := range m.allEdits() {
		out = append(out, e.snapshot())
	}
	return out
}

func (m *Manager) findEdit(id string) (*edit, error) {
	for _, e := range m.allEdits() {
		if e.snapshot().ID == id {
			return e, nil
		}
	}
	return nil, errEditGone
}

// updateEdit changes what is known, saves it and tells the frontend.
func (m *Manager) updateEdit(e *edit, fn func(s *savedEdit)) {
	e.mu.Lock()
	before := e.saved
	fn(&e.saved)
	if e.saved == before || e.closed {
		e.mu.Unlock()
		return
	}
	e.saved.Edit.Revision = m.editRevision.Add(1)
	_ = e.saveLocked()
	info := e.saved.Edit
	e.mu.Unlock()
	m.tellEdit(info)
}

func (m *Manager) tellEdit(info Edit) {
	m.mu.Lock()
	cb := m.onEdit
	m.mu.Unlock()
	if cb != nil {
		cb(info)
	}
}

func (e *edit) saveLocked() error {
	raw, err := json.Marshal(e.saved)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(e.dir, "edit.json"), raw)
}

func (e *edit) setState(m *Manager, state string, problem error) {
	m.updateEdit(e, func(s *savedEdit) {
		s.Edit.State, s.Edit.Problem = state, ""
		if problem != nil {
			s.Edit.Problem = problem.Error()
		}
	})
}

// upload is the copy as it is sent, so that saving meanwhile changes nothing.
func (e *edit) upload() string { return filepath.Join(e.dir, "upload") }
func (e *edit) alive() string  { return filepath.Join(e.dir, "alive") }

// localName is name without what this computer does not allow in one.
func localName(name string) string {
	if runtime.GOOS == "windows" {
		name = strings.TrimRight(strings.Map(func(r rune) rune {
			if r < ' ' || strings.ContainsRune(`<>:"\|?*`, r) {
				return '_'
			}
			return r
		}, name), ". ")
	}
	if name == "" {
		return "file"
	}
	return name
}

// OpenEdit makes a private copy of a file on a server, or finds the one that is
// already open. The caller starts the application.
func (m *Manager) OpenEdit(ctx context.Context, linkID, file, appID, appName string, large bool) (Edit, error) {
	if !strings.HasPrefix(linkID, ProtocolSFTP+":") {
		return Edit{}, errors.New("this is only possible over SFTP")
	}
	dir, name := path.Split(file)
	file, err := childOf(path.Clean(dir), name)
	if err != nil {
		return Edit{}, err
	}
	serverID := strings.TrimPrefix(linkID, ProtocolSFTP+":")
	server, err := m.server(serverID)
	if err != nil {
		return Edit{}, err
	}
	if !filepath.IsAbs(m.editsDir) {
		return Edit{}, errors.New("this user has no folder for temporary files")
	}
	m.opening.Lock()
	defer m.opening.Unlock()
	account := m.account(linkID)
	for _, e := range m.allEdits() {
		e.mu.Lock()
		same := e.saved.Edit.LinkID == linkID && e.saved.Edit.File == file && e.saved.Account == account
		e.mu.Unlock()
		if same {
			m.updateEdit(e, func(s *savedEdit) { s.Edit.AppID, s.Edit.AppName = appID, appName })
			return e.snapshot(), m.freshen(ctx, e)
		}
	}

	from, err := m.openPlace(ctx, linkID, path.Dir(file))
	if err != nil {
		return Edit{}, fileProblem(err)
	}
	defer from.Close()
	id := newID()
	e := &edit{dir: filepath.Join(m.editsDir, id), kick: make(chan struct{}, 1), done: make(chan struct{})}
	local := filepath.Join(e.dir, "file", localName(name))
	if err := os.MkdirAll(filepath.Dir(local), 0o700); err != nil {
		return Edit{}, err
	}
	base, err := download(ctx, from.c, file, local, large)
	if err == nil {
		e.saved = savedEdit{Account: account, Base: base, Edit: Edit{
			ID: id, LinkID: linkID, ServerID: serverID, Server: server.Name, File: file, Local: local,
			AppID: appID, AppName: appName, State: EditSynced, LastSynced: now(), Revision: m.editRevision.Add(1),
		}}
		err = e.saveLocked()
	}
	if err != nil {
		_ = os.RemoveAll(e.dir)
		return Edit{}, fileProblem(err)
	}
	m.watchEdit(e)
	info := e.snapshot()
	m.tellEdit(info)
	return info, nil
}

func newLocal(file string) (*os.File, error) {
	return os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
}

// download copies file whole and says what it was like.
func download(ctx context.Context, c *sftp.Client, file, local string, large bool) (remoteFile, error) {
	defer context.AfterFunc(ctx, func() { _ = c.Close() })()
	info, err := c.Stat(file)
	if err != nil {
		return remoteFile{}, err
	}
	if !info.Mode().IsRegular() {
		return remoteFile{}, errors.New("this is not a regular file")
	}
	if info.Size() > maxEditUnasked && !large {
		return remoteFile{}, errEditLarge
	}
	src, err := c.Open(file)
	if err != nil {
		return remoteFile{}, err
	}
	defer src.Close()
	dst, err := newLocal(local)
	if err != nil {
		return remoteFile{}, err
	}
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, sum), src)
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return remoteFile{}, err
	}
	return remoteFile{Size: n, Modified: info.ModTime(), Hash: hex.EncodeToString(sum.Sum(nil))}, nil
}

// freshen brings the copy up to date when only the server's file changed.
func (m *Manager) freshen(ctx context.Context, e *edit) error {
	e.busy.Lock()
	defer e.busy.Unlock()
	m.lookAt(e, true)
	info := e.snapshot()
	if info.State != EditSynced {
		return nil
	}
	from, err := m.openPlace(ctx, info.LinkID, path.Dir(info.File))
	if err != nil {
		return fileProblem(err)
	}
	defer from.Close()
	e.mu.Lock()
	base := e.saved.Base
	e.mu.Unlock()
	at, err := from.c.Stat(info.File)
	if err != nil {
		return fileProblem(err)
	}
	if at.Size() == base.Size && at.ModTime().Equal(base.Modified) {
		return nil
	}
	fresh := info.Local + ".new"
	base, err = download(ctx, from.c, info.File, fresh, true)
	if err == nil {
		err = os.Rename(fresh, info.Local)
	}
	if err != nil {
		_ = os.Remove(fresh)
		return fileProblem(err)
	}
	e.hash = base.Hash
	if at, err := os.Stat(info.Local); err == nil {
		e.size, e.time, e.settled = at.Size(), at.ModTime(), true
	}
	m.updateEdit(e, func(s *savedEdit) { s.Base, s.Edit.LastSynced = base, now() })
	return nil
}

// watchEdit follows the copy until the edit is closed or the app quits.
func (m *Manager) watchEdit(e *edit) {
	ctx, cancel := context.WithCancel(context.Background())
	e.stop = cancel
	if at, err := os.Stat(e.saved.Edit.Local); err == nil {
		e.size, e.time, e.settled, e.hash = at.Size(), at.ModTime(), true, e.saved.Base.Hash
	}
	if e.saved.Edit.Left {
		// Its content was compared when it was found.
		e.hash = ""
	}
	_ = os.WriteFile(e.alive(), nil, 0o600)
	m.mu.Lock()
	m.edits = append(m.edits, e)
	every := m.editEvery
	m.mu.Unlock()
	go func() {
		defer close(e.done)
		tick := time.NewTicker(every)
		defer tick.Stop()
		sign := time.NewTicker(editAlive / 3)
		defer sign.Stop()
		for {
			now := false
			select {
			case <-ctx.Done():
				return
			case <-sign.C:
				at := time.Now()
				_ = os.Chtimes(e.alive(), at, at)
				continue
			case <-e.kick:
				now = true
			case <-tick.C:
			}
			e.busy.Lock()
			m.lookAt(e, now)
			e.mu.Lock()
			want := e.want
			e.mu.Unlock()
			if want && ctx.Err() == nil {
				m.push(ctx, e)
			}
			e.busy.Unlock()
		}
	}()
}

// lookAt notices what was saved. An editor may write in several steps, so a
// change counts once the file rests for one round, or at once with now.
func (m *Manager) lookAt(e *edit, now bool) {
	info := e.snapshot()
	at, err := os.Stat(info.Local)
	if err != nil || !at.Mode().IsRegular() {
		// Many editors put a new file in place of the old one.
		if e.missed++; e.missed == 5 {
			e.mu.Lock()
			e.want = false
			e.mu.Unlock()
			e.setState(m, EditFailed, errors.New("the copy on this computer is gone, so nothing can be uploaded"))
		}
		return
	}
	back := e.missed >= 5
	e.missed = 0
	if at.Size() != e.size || !at.ModTime().Equal(e.time) || back {
		e.size, e.time, e.settled = at.Size(), at.ModTime(), false
		if !now {
			return
		}
	}
	if e.settled {
		return
	}
	hash, err := hashOf(info.Local)
	if err != nil {
		return
	}
	e.settled = true
	if hash == e.hash && !back {
		return
	}
	e.hash = hash
	e.mu.Lock()
	base, torn := e.saved.Base, e.saved.Torn
	unchanged := hash == base.Hash && !torn
	conflict := e.saved.Edit.State == EditConflict
	e.want = !unchanged && !conflict
	e.mu.Unlock()
	m.updateEdit(e, func(s *savedEdit) {
		s.Edit.LastSaved, s.Edit.Left = stamp(at.ModTime()), false
		switch {
		case unchanged:
			s.Edit.State, s.Edit.Problem = EditSynced, ""
		case !conflict:
			s.Edit.State, s.Edit.Problem = EditChanged, ""
		}
	})
}

func hashOf(file string) (string, error) {
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sum := sha256.New()
	_, err = io.Copy(sum, f)
	return hex.EncodeToString(sum.Sum(nil)), err
}

// push uploads the copy. What may pass is tried again a few times; without a
// connection it waits for the next one.
func (m *Manager) push(ctx context.Context, e *edit) {
	give := func() {
		e.mu.Lock()
		e.want = false
		e.mu.Unlock()
	}
	for try := 1; ; try++ {
		info := e.snapshot()
		if err := m.assertWritable(); err != nil {
			give()
			e.setState(m, EditFailed, err)
			return
		}
		if _, err := m.server(info.ServerID); err != nil {
			give()
			e.setState(m, EditFailed, err)
			return
		}
		if _, _, err := m.liveClient(info.LinkID); err != nil {
			e.setState(m, EditDisconnected, nil)
			return
		}
		e.mu.Lock()
		same := e.saved.Account == m.account(info.LinkID)
		e.mu.Unlock()
		if !same {
			give()
			e.setState(m, EditFailed, errors.New("the server's address or user was changed since this file was opened"))
			return
		}
		e.setState(m, EditUploading, nil)
		err := m.pushOnce(ctx, e, info)
		switch {
		case err == nil:
			give()
			return
		case ctx.Err() != nil:
			// The app is closing. The next run finds the change.
			e.setState(m, EditChanged, nil)
			return
		case errors.Is(err, errEditConflict):
			give()
			e.setState(m, EditConflict, err)
			return
		case isLost(err):
			e.setState(m, EditDisconnected, nil)
			return
		case errors.Is(err, fs.ErrPermission), try == editTries:
			give()
			e.setState(m, EditFailed, fileProblem(err))
			return
		}
		select {
		case <-ctx.Done():
		case <-time.After(m.linkRetry << (try - 1)):
		}
	}
}

func (m *Manager) pushOnce(ctx context.Context, e *edit, info Edit) error {
	place, err := m.openPlace(ctx, info.LinkID, path.Dir(info.File))
	if err != nil {
		return err
	}
	defer place.Close()
	c := place.c
	// The library's calls take no context; closing its channel ends them.
	defer context.AfterFunc(ctx, func() { _ = c.Close() })()

	e.mu.Lock()
	base, torn, seen, replace := e.saved.Base, e.saved.Torn, e.seen, e.replace
	e.mu.Unlock()
	remote, err := remoteState(c, info.File, base)
	if err != nil {
		return err
	}
	local, err := hashOf(info.Local)
	if err != nil {
		return err
	}
	ours := remote.Hash == base.Hash && !remote.Missing
	if !ours && torn && !remote.Missing {
		// Half of our own upload.
		if ours, err = isTorn(c, info.File, e.upload()); err != nil {
			return err
		}
	}
	allowed := replace && remote == seen
	if !ours && !allowed && remote.Hash != local {
		e.mu.Lock()
		e.seen, e.replace = remote, false
		e.mu.Unlock()
		if remote.Missing {
			return fmt.Errorf("%w: it is no longer there", errEditConflict)
		}
		return errEditConflict
	}
	size, hash, err := copyLocal(info.Local, e.upload())
	if err != nil {
		return err
	}
	if hash != remote.Hash || remote.Missing {
		// Saved first: should this end half way, the next try has to know.
		m.updateEdit(e, func(s *savedEdit) { s.Torn = true })
		if err := send(c, e.upload(), info.File, remote.Missing); err != nil {
			return explain(c, path.Dir(info.File), err)
		}
	}
	at, err := c.Stat(info.File)
	if err != nil {
		return err
	}
	if at.Size() != size {
		return errors.New("the server kept only a part of the file")
	}
	e.mu.Lock()
	e.replace, e.seen = false, remoteFile{}
	e.mu.Unlock()
	m.updateEdit(e, func(s *savedEdit) {
		s.Torn, s.Base = false, remoteFile{Size: size, Modified: at.ModTime(), Hash: hash}
		s.Edit.State, s.Edit.Problem, s.Edit.LastSynced, s.Edit.Left = EditSynced, "", now(), false
	})
	_ = os.Remove(e.upload())
	if hash != e.hash {
		// Saved again since; the next look finds it.
		e.settled = false
	}
	return nil
}

// remoteState reads the file only when its size and time cannot tell. Time is
// counted in seconds, so a small file is always read.
func remoteState(c *sftp.Client, file string, base remoteFile) (remoteFile, error) {
	info, err := c.Stat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return remoteFile{Missing: true}, nil
	}
	if err != nil {
		return remoteFile{}, err
	}
	if !info.Mode().IsRegular() {
		return remoteFile{}, errors.New("this is no longer a regular file on the server")
	}
	now := remoteFile{Size: info.Size(), Modified: info.ModTime(), Hash: base.Hash}
	if now.Size == base.Size && now.Modified.Equal(base.Modified) && now.Size > maxTextFile {
		return now, nil
	}
	f, err := c.Open(file)
	if err != nil {
		return remoteFile{}, err
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(sum, f); err != nil {
		return remoteFile{}, err
	}
	now.Hash = hex.EncodeToString(sum.Sum(nil))
	return now, nil
}

// isTorn says whether the server's file is what an upload that broke off leaves:
// the start of it, with zeros where blocks did not arrive.
func isTorn(c *sftp.Client, file, upload string) (bool, error) {
	sent, err := os.Open(upload)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer sent.Close()
	got, err := c.Open(file)
	if err != nil {
		return false, err
	}
	defer got.Close()
	a, b := make([]byte, 64<<10), make([]byte, 64<<10)
	for {
		n, err := io.ReadFull(got, a)
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			return false, err
		}
		if n == 0 {
			return true, nil
		}
		if _, err := io.ReadFull(sent, b[:n]); err != nil {
			return false, nil
		}
		for i := range n {
			if a[i] != b[i] && a[i] != 0 {
				return false, nil
			}
		}
	}
}

func copyLocal(from, to string) (int64, string, error) {
	src, err := os.Open(from)
	if err != nil {
		return 0, "", err
	}
	defer src.Close()
	dst, err := newLocal(to)
	if err != nil {
		return 0, "", err
	}
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, sum), src)
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	return n, hex.EncodeToString(sum.Sum(nil)), err
}

// send writes into the existing file, which keeps its owner, mode and links.
func send(c *sftp.Client, from, to string, missing bool) error {
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	flags := os.O_WRONLY | os.O_TRUNC
	if missing {
		flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
	}
	dst, err := c.OpenFile(to, flags)
	if err != nil {
		return err
	}
	_, err = dst.ReadFrom(src)
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	return err
}

func (e *edit) wake() {
	select {
	case e.kick <- struct{}{}:
	default:
	}
}

// UploadEdit uploads now what was not uploaded yet. It returns at once.
func (m *Manager) UploadEdit(id string) error { return m.wantEdit(id, false) }

// ReplaceWithEdit settles a conflict: the copy replaces the server's file as the
// user was shown it. A still newer one is a conflict again.
func (m *Manager) ReplaceWithEdit(id string) error { return m.wantEdit(id, true) }

func (m *Manager) wantEdit(id string, replace bool) error {
	e, err := m.findEdit(id)
	if err != nil {
		return err
	}
	if err := m.assertWritable(); err != nil {
		return err
	}
	e.mu.Lock()
	if e.saved.Edit.Pending() {
		e.want, e.replace = true, replace
	}
	e.mu.Unlock()
	e.wake()
	return nil
}

// FlushEdits uploads what is left of these edits, or of all with none given, and
// waits. It returns those that are still not on the server.
func (m *Manager) FlushEdits(ctx context.Context, ids []string) []Edit {
	left := []Edit{}
	var all []*edit
	for _, e := range m.allEdits() {
		if len(ids) == 0 || slices.Contains(ids, e.snapshot().ID) {
			all = append(all, e)
		}
	}
	each(len(all), filesAtOnce, func(i int) {
		e := all[i]
		e.busy.Lock()
		defer e.busy.Unlock()
		m.lookAt(e, true)
		info := e.snapshot()
		if info.Pending() && info.State != EditConflict && ctx.Err() == nil && e.missed == 0 {
			m.push(ctx, e)
		}
	})
	for _, e := range all {
		if info := e.snapshot(); info.Pending() {
			left = append(left, info)
		}
	}
	return left
}

// PendingEdits counts what is only on this computer, also what was saved a
// moment ago.
func (m *Manager) PendingEdits() int {
	n := 0
	for _, e := range m.allEdits() {
		if e.busy.TryLock() {
			m.lookAt(e, true)
			e.busy.Unlock()
		}
		if e.snapshot().Pending() {
			n++
		}
	}
	return n
}

// CloseEdit stops the upload and deletes the copy, whatever it holds.
func (m *Manager) CloseEdit(id string) error {
	e, err := m.findEdit(id)
	if err != nil {
		return err
	}
	e.stop()
	<-e.done
	e.busy.Lock()
	defer e.busy.Unlock()
	m.mu.Lock()
	m.edits = slices.DeleteFunc(m.edits, func(o *edit) bool { return o == e })
	m.mu.Unlock()
	e.mu.Lock()
	e.closed = true
	info := e.saved.Edit
	e.mu.Unlock()
	err = os.RemoveAll(e.dir)
	info.State, info.Revision = EditClosed, m.editRevision.Add(1)
	m.tellEdit(info)
	return err
}

// KeepEdit saves the copy into a folder of the user, under a free name, and
// closes the edit. The server's file stays as it is.
func (m *Manager) KeepEdit(id, dir string) (string, error) {
	e, err := m.findEdit(id)
	if err != nil {
		return "", err
	}
	info := e.snapshot()
	src, err := os.Open(info.Local)
	if err != nil {
		return "", err
	}
	defer src.Close()
	name := filepath.Base(info.Local)
	base, ext := splitName(name)
	for n := 2; ; n++ {
		to := filepath.Join(dir, name)
		dst, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, fs.ErrExist) && n < maxRenameTries {
			name = fmt.Sprintf("%s (%d)%s", base, n, ext)
			continue
		}
		if err != nil {
			return "", err
		}
		_, err = io.Copy(dst, src)
		if closeErr := dst.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			_ = os.Remove(to)
			return "", err
		}
		return to, m.CloseEdit(id)
	}
}

// stopEdits ends the uploads and leaves the copies: an editor may still have
// them open. The next run deletes those that hold nothing new.
func (m *Manager) stopEdits() {
	m.mu.Lock()
	all := m.edits
	m.edits = nil
	if m.adopting != nil {
		m.adopting.Stop()
	}
	m.mu.Unlock()
	for _, e := range all {
		e.stop()
	}
	for _, e := range all {
		<-e.done
		_ = os.Remove(e.alive())
	}
}

// AdoptEdits takes over what earlier runs left and deletes the copies that hold
// nothing the server does not have.
func (m *Manager) AdoptEdits() {
	if !filepath.IsAbs(m.editsDir) {
		return
	}
	found, _ := os.ReadDir(m.editsDir)
	again := false
	for _, entry := range found {
		dir := filepath.Join(m.editsDir, entry.Name())
		if !entry.IsDir() || slices.ContainsFunc(m.allEdits(), func(e *edit) bool { return e.dir == dir }) {
			continue
		}
		if sign, err := os.Stat(filepath.Join(dir, "alive")); err == nil && time.Since(sign.ModTime()) < editAlive {
			// Another Nemesis has it, or had until a moment ago.
			again = true
			continue
		}
		m.adopt(dir, entry.Name())
	}
	m.mu.Lock()
	if again {
		m.adopting = time.AfterFunc(editAlive+time.Second, m.AdoptEdits)
	}
	m.mu.Unlock()
}

func (m *Manager) adopt(dir, id string) {
	e := &edit{dir: dir, kick: make(chan struct{}, 1), done: make(chan struct{})}
	raw, err := os.ReadFile(filepath.Join(dir, "edit.json"))
	if err != nil || json.Unmarshal(raw, &e.saved) != nil {
		// One that was never opened has no edit.json. A damaged one is left alone:
		// its copy may be all there is of somebody's work.
		if errors.Is(err, fs.ErrNotExist) {
			if info, statErr := os.Stat(dir); statErr == nil && time.Since(info.ModTime()) > time.Hour {
				_ = os.RemoveAll(dir)
			}
		}
		return
	}
	s := &e.saved
	if s.Edit.ID != id || filepath.Dir(s.Edit.Local) != filepath.Join(dir, "file") {
		return
	}
	hash, err := hashOf(s.Edit.Local)
	if errors.Is(err, fs.ErrNotExist) || err == nil && hash == s.Base.Hash && !s.Torn {
		_ = os.RemoveAll(dir)
		return
	}
	if err != nil {
		return
	}
	s.Edit.State, s.Edit.Problem, s.Edit.Left, s.Edit.Revision = EditChanged, "", true, m.editRevision.Add(1)
	m.watchEdit(e)
	m.tellEdit(s.Edit)
}
