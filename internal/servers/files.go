package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/textproto"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jlaffaye/ftp"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	filesTimeout = 30 * time.Second
	// maxTextFile and maxImage bound what is loaded into the editor and viewer.
	maxTextFile = 2 << 20
	maxImage    = 16 << 20

	FileTypeDir   = "dir"
	FileTypeFile  = "file"
	FileTypeLink  = "link"
	FileTypeOther = "other"
)

var (
	errNotConnected   = errors.New("not connected to this server")
	errConnectionLost = errors.New("connection lost")
	errTooSlow        = errors.New("the server took too long to answer")
)

// FileEntry is one item of a folder on a server.
type FileEntry struct {
	Name string `json:"name"`
	Type string `json:"type"`
	// ToDir is set on a link that leads to a folder, and Target is where a
	// link points.
	ToDir    bool   `json:"toDir"`
	Target   string `json:"target"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	// Mode is what ls prints, such as drwxr-xr-x, and Perm the same as a
	// number, setuid, setgid and sticky included.
	Mode string `json:"mode"`
	Perm uint32 `json:"perm"`
	// UID and GID are "" where they are not known, as over FTP and on Windows.
	// Owner and Group are their names, "" for an ID without one.
	UID   string `json:"uid"`
	GID   string `json:"gid"`
	Owner string `json:"owner"`
	Group string `json:"group"`
	// Hidden is a name that starts with a dot, or the attribute of Windows.
	Hidden bool `json:"hidden"`
}

type FileListing struct {
	Path    string      `json:"path"`
	Entries []FileEntry `json:"entries"`
}

type TextFile struct {
	Text string `json:"text"`
	// Binary files come without text.
	Binary   bool   `json:"binary"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
}

// liveClient returns the connection to a server, and never signs in: files are
// only reachable on a server the user is connected to.
func (m *Manager) liveClient(id string) (*ssh.Client, *conn, error) {
	if isLinkID(id) {
		client, c, ftp, err := m.liveLink(id)
		if ftp != nil {
			err = errors.New("this is not possible over FTP")
		}
		return client, c, err
	}
	if _, err := m.server(id); err != nil {
		return nil, nil, err
	}
	c := m.conn(id)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.client == nil {
		return nil, nil, errNotConnected
	}
	return c.client, c, nil
}

func openSFTP(ctx context.Context, client *ssh.Client) (*sftp.Client, error) {
	type opened struct {
		c   *sftp.Client
		err error
	}
	ch := make(chan opened, 1)
	go func() {
		// Concurrent writes are safe here: every block is acknowledged in full
		// before it counts as written.
		c, err := sftp.NewClient(client, sftp.UseConcurrentWrites(true))
		ch <- opened{c, err}
	}()
	select {
	case o := <-ch:
		if o.err != nil {
			return nil, fmt.Errorf("%w: %w", errNoSFTP, o.err)
		}
		return o.c, nil
	case <-ctx.Done():
		go func() {
			if o := <-ch; o.c != nil {
				_ = o.c.Close()
			}
		}()
		return nil, errTooSlow
	}
}

// browser returns the SFTP channel that browsing shares. It lives as long as
// the SSH connection it was opened on.
func (m *Manager) browser(ctx context.Context, id string) (*sftp.Client, error) {
	client, c, err := m.liveClient(id)
	if err != nil {
		return nil, err
	}
	c.filesMu.Lock()
	defer c.filesMu.Unlock()
	if c.files != nil && c.filesOn == client {
		return c.files, nil
	}
	files, err := openSFTP(ctx, client)
	if err != nil {
		return nil, err
	}
	c.shareLocked(files, client)
	return files, nil
}

// shareLocked keeps files for browsing until it ends.
func (c *conn) shareLocked(files *sftp.Client, client *ssh.Client) {
	c.files, c.filesOn = files, client
	go func() {
		_ = files.Wait()
		c.filesMu.Lock()
		if c.files == files {
			c.files, c.filesOn = nil, nil
		}
		c.filesMu.Unlock()
	}()
}

// withFiles runs fn on the shared channel. The library's calls take no
// context, so one that hangs is left behind.
func withFiles[T any](ctx context.Context, m *Manager, id string, fn func(*sftp.Client) (T, error)) (T, error) {
	var zero T
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	files, err := m.browser(ctx, id)
	if err != nil {
		return zero, err
	}
	type answer struct {
		v   T
		err error
	}
	ch := make(chan answer, 1)
	go func() {
		v, err := fn(files)
		ch <- answer{v, err}
	}()
	select {
	case a := <-ch:
		if a.err != nil {
			return zero, fileProblem(a.err)
		}
		return a.v, nil
	case <-ctx.Done():
		return zero, errTooSlow
	}
}

func isLost(err error) bool {
	// An FTP server that still explains itself is still there.
	var said *textproto.Error
	if errors.As(err, &said) {
		return said.Code == ftp.StatusNotAvailable
	}
	var network *net.OpError
	return errors.As(err, &network) || errors.Is(err, os.ErrDeadlineExceeded) ||
		errors.Is(err, sftp.ErrSSHFxConnectionLost) || errors.Is(err, errConnectionLost) || errors.Is(err, net.ErrClosed) ||
		errors.Is(err, errNotConnected) || errors.Is(err, io.ErrClosedPipe) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)
}

// fileProblem words an SFTP error for the user.
var errNotAFolder = errors.New("this is a file, not a folder")

func fileProblem(err error) error {
	var status *sftp.StatusError
	var said *textproto.Error
	switch {
	case err == nil:
		return nil
	case errors.As(err, &said) && said.Code != ftp.StatusNotAvailable:
		return fmt.Errorf("the server answered: %w", said)
	case errors.Is(err, errNotConnected):
		return err
	case isLost(err):
		return errConnectionLost
	case errors.Is(err, fs.ErrPermission):
		return errors.New("permission denied")
	case errors.Is(err, fs.ErrNotExist):
		return errors.New("no such file or directory")
	case errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxFailure:
		return errors.New("the server refused without saying why")
	case errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxOpUnsupported:
		return errors.New("the server does not support this")
	}
	return err
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func unixPerm(mode fs.FileMode) uint32 {
	perm := uint32(mode.Perm())
	for _, bit := range specialBits {
		if mode&bit.mode != 0 {
			perm |= bit.unix
		}
	}
	return perm
}

var specialBits = []struct {
	mode fs.FileMode
	unix uint32
}{{fs.ModeSetuid, 0o4000}, {fs.ModeSetgid, 0o2000}, {fs.ModeSticky, 0o1000}}

func fileMode(perm uint32) fs.FileMode {
	mode := fs.FileMode(perm & 0o777)
	for _, bit := range specialBits {
		if perm&bit.unix != 0 {
			mode |= bit.mode
		}
	}
	return mode
}

func modeString(mode fs.FileMode) string {
	kind := byte('-')
	switch {
	case mode.IsDir():
		kind = 'd'
	case mode&fs.ModeSymlink != 0:
		kind = 'l'
	case mode&fs.ModeNamedPipe != 0:
		kind = 'p'
	case mode&fs.ModeSocket != 0:
		kind = 's'
	case mode&fs.ModeCharDevice != 0:
		kind = 'c'
	case mode&fs.ModeDevice != 0:
		kind = 'b'
	}
	out := []byte{kind}
	for i, c := range []byte("rwxrwxrwx") {
		if mode&(1<<(8-i)) == 0 {
			c = '-'
		}
		out = append(out, c)
	}
	for i, bit := range specialBits {
		if mode&bit.mode == 0 {
			continue
		}
		at, on := 3+3*i, "sst"[i]
		if out[at] == '-' {
			on -= 'a' - 'A'
		}
		out[at] = on
	}
	return string(out)
}

func entryOf(info fs.FileInfo) FileEntry {
	e := FileEntry{Name: info.Name(), Size: info.Size(), Modified: stamp(info.ModTime()), Mode: modeString(info.Mode()), Perm: unixPerm(info.Mode()), Hidden: isHidden(info)}
	e.UID, e.GID = ownerIDs(info)
	switch {
	case info.IsDir():
		e.Type = FileTypeDir
	case info.Mode()&fs.ModeSymlink != 0:
		e.Type = FileTypeLink
	case info.Mode().IsRegular():
		e.Type = FileTypeFile
	default:
		e.Type = FileTypeOther
	}
	return e
}

// ListFiles reads a folder; "" is the folder the user signs in to.
func (m *Manager) ListFiles(ctx context.Context, id, dir string) (FileListing, error) {
	listing, err := m.listFiles(ctx, id, dir)
	// Only the FTP / SFTP window shows owners. It has connections of its own.
	if err == nil && (id == "" || isLinkID(id)) {
		m.nameOwners(ctx, id, listing.Entries)
	}
	return listing, err
}

func (m *Manager) listFiles(ctx context.Context, id, dir string) (FileListing, error) {
	if o, err := m.other(id); o != nil || err != nil {
		if err != nil {
			return FileListing{Entries: []FileEntry{}}, err
		}
		return withTimeout(ctx, func() (FileListing, error) { return o.list(dir) })
	}
	return withFiles(ctx, m, id, func(c *sftp.Client) (FileListing, error) {
		listing := FileListing{Path: path.Clean(dir), Entries: []FileEntry{}}
		if dir == "" {
			home, err := c.RealPath(".")
			if err != nil {
				return listing, err
			}
			listing.Path = home
		} else if !path.IsAbs(dir) {
			return listing, errors.New("this is not a full path")
		}
		infos, err := c.ReadDir(listing.Path)
		if err != nil {
			if info, statErr := c.Stat(listing.Path); statErr == nil && !info.IsDir() {
				err = errNotAFolder
			}
			return listing, err
		}
		for _, info := range infos {
			if checkName(info.Name()) == nil {
				listing.Entries = append(listing.Entries, entryOf(info))
			}
		}
		// Links take two more questions each, asked together so that a folder
		// full of them does not wait for one answer after the other.
		var wg sync.WaitGroup
		slots := make(chan struct{}, 32)
		for i := range listing.Entries {
			e := &listing.Entries[i]
			if e.Type != FileTypeLink {
				continue
			}
			wg.Go(func() {
				slots <- struct{}{}
				defer func() { <-slots }()
				full := path.Join(listing.Path, e.Name)
				e.Target, _ = c.ReadLink(full)
				if info, err := c.Stat(full); err == nil {
					e.ToDir = info.IsDir()
				}
			})
		}
		wg.Wait()
		return listing, nil
	})
}

// checkName accepts a single path element. It guards against typed names and
// against a server that answers with a path to escape by.
func checkName(name string) error {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") {
		return fmt.Errorf("%q is not a valid name", name)
	}
	return nil
}

func childOf(dir, name string) (string, error) {
	if !path.IsAbs(dir) {
		return "", errors.New("this is not a full path")
	}
	if err := checkName(name); err != nil {
		return "", err
	}
	return path.Join(dir, name), nil
}

// systemDirs are never deleted or renamed: that breaks the server, and no one
// means it.
var systemDirs = []string{
	"/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib32", "/lib64", "/opt", "/proc", "/root",
	"/run", "/sbin", "/srv", "/sys", "/tmp", "/usr", "/usr/bin", "/usr/lib", "/usr/lib64", "/usr/sbin",
	"/var", "/var/lib", "/var/log",
}

// resolve follows every link in p, which must exist. OpenSSH does this for
// RealPath, but the protocol does not ask it to and other servers do not.
func resolve(c *sftp.Client, p string) (string, error) {
	p, err := c.RealPath(p)
	if err != nil {
		return "", err
	}
	done, rest := "/", strings.Split(strings.Trim(p, "/"), "/")
	for links := 0; len(rest) > 0; {
		next := path.Join(done, rest[0])
		rest = rest[1:]
		info, err := c.Lstat(next)
		if err != nil {
			return "", err
		}
		if info.Mode()&fs.ModeSymlink == 0 {
			done = next
			continue
		}
		if links++; links > 40 {
			return "", errors.New("too many links")
		}
		to, err := c.ReadLink(next)
		if err != nil {
			return "", err
		}
		if path.IsAbs(to) {
			done = "/"
		}
		rest = append(strings.Split(strings.Trim(to, "/"), "/"), rest...)
	}
	return done, nil
}

// checkRemovable refuses the folders a server cannot do without, looking
// through links in the path that leads to them.
func checkRemovable(c *sftp.Client, dir, name string) error {
	real, err := resolve(c, dir)
	if err != nil {
		return err
	}
	full := path.Join(real, name)
	home, _ := resolve(c, ".")
	if slices.Contains(systemDirs, full) || full == home {
		return fmt.Errorf("%s is protected: the server needs this folder", full)
	}
	return nil
}

func exists(c *sftp.Client, p string) (bool, error) {
	_, err := c.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// change runs fn on a name in a folder, unless read-only mode is on.
func (m *Manager) change(ctx context.Context, id, dir, name string, fn func(c *sftp.Client, full string) error) error {
	if err := m.assertWritable(); err != nil {
		return err
	}
	full, err := childOf(dir, name)
	if err != nil {
		return err
	}
	_, err = withFiles(ctx, m, id, func(c *sftp.Client) (struct{}, error) { return struct{}{}, explain(c, dir, fn(c, full)) })
	return err
}

func (m *Manager) create(ctx context.Context, id, dir, name string, make func(c *sftp.Client, full string) error) error {
	return m.change(ctx, id, dir, name, func(c *sftp.Client, full string) error {
		if taken, err := exists(c, full); err != nil {
			return err
		} else if taken {
			return fmt.Errorf("%s already exists", name)
		}
		return make(c, full)
	})
}

// changeOther runs fn on a file system without SFTP. done is false when id has it.
func (m *Manager) changeOther(ctx context.Context, id string, fn func(otherFiles) error) (done bool, err error) {
	o, err := m.other(id)
	if o == nil && err == nil {
		return false, nil
	}
	if err == nil {
		err = m.assertWritable()
	}
	if err != nil {
		return true, err
	}
	_, err = withTimeout(ctx, func() (struct{}, error) { return struct{}{}, fn(o) })
	return true, err
}

func (m *Manager) CreateFolder(ctx context.Context, id, dir, name string) error {
	if done, err := m.changeOther(ctx, id, func(o otherFiles) error { return createOther(o, dir, name) }); done {
		return err
	}
	return m.create(ctx, id, dir, name, func(c *sftp.Client, full string) error { return c.Mkdir(full) })
}

// CreateFile makes an empty file. O_EXCL refuses a name that is taken even
// when it was taken a moment ago.
func (m *Manager) CreateFile(ctx context.Context, id, dir, name string) error {
	if id == "" {
		_, err := m.changeOther(ctx, id, func(o otherFiles) error { return createLocalFile(o, dir, name) })
		return err
	}
	return m.create(ctx, id, dir, name, func(c *sftp.Client, full string) error {
		f, err := c.OpenFile(full, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
		if err != nil {
			return err
		}
		return f.Close()
	})
}

func (m *Manager) RenameFile(ctx context.Context, id, dir, name, newName string) error {
	if name == newName {
		return nil
	}
	if done, err := m.changeOther(ctx, id, func(o otherFiles) error { return renameOther(o, dir, name, newName) }); done {
		return err
	}
	target, err := childOf(dir, newName)
	if err != nil {
		return err
	}
	return m.change(ctx, id, dir, name, func(c *sftp.Client, full string) error {
		if err := checkRemovable(c, dir, name); err != nil {
			return err
		}
		if taken, err := exists(c, target); err != nil {
			return err
		} else if taken {
			return fmt.Errorf("%s already exists", newName)
		}
		return c.Rename(full, target)
	})
}

// SetFileMode is chmod on each name, without descending into folders.
func (m *Manager) SetFileMode(ctx context.Context, id, dir string, names []string, perm uint32) error {
	if perm > 0o7777 {
		return errors.New("permissions are at most 7777")
	}
	for _, name := range names {
		err := m.change(ctx, id, dir, name, func(c *sftp.Client, full string) error {
			// chmod on a link changes what it points to, which may be anywhere.
			if info, err := c.Lstat(full); err != nil {
				return err
			} else if info.Mode()&fs.ModeSymlink != 0 {
				return errors.New("a link has no permissions of its own")
			}
			return c.Chmod(full, fileMode(perm))
		})
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

// readWhole refuses anything but a regular file: reading a pipe or a device
// may never end.
func readWhole(c *sftp.Client, p string, limit int64) ([]byte, fs.FileInfo, error) {
	info, err := c.Stat(p)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, errors.New("this is not a regular file")
	}
	tooBig := fmt.Errorf("this file is larger than %d MB; download it to open it", limit>>20)
	if info.Size() > limit {
		return nil, nil, tooBig
	}
	f, err := c.Open(p)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err == nil && int64(len(raw)) > limit {
		err = tooBig
	}
	return raw, info, err
}

func (m *Manager) ReadTextFile(ctx context.Context, id, file string) (TextFile, error) {
	if id == "" {
		return withTimeout(ctx, func() (TextFile, error) { return readLocalText(file) })
	}
	return withFiles(ctx, m, id, func(c *sftp.Client) (TextFile, error) {
		raw, info, err := readWhole(c, file, maxTextFile)
		if err != nil {
			return TextFile{}, err
		}
		return textOf(raw, info), nil
	})
}

func textOf(raw []byte, info fs.FileInfo) TextFile {
	out := TextFile{Size: info.Size(), Modified: stamp(info.ModTime())}
	if !utf8.Valid(raw) || slices.Contains(raw, 0) {
		out.Binary = true
	} else {
		out.Text = string(raw)
	}
	return out
}

func (m *Manager) ReadImageFile(ctx context.Context, id, file string) ([]byte, error) {
	return withFiles(ctx, m, id, func(c *sftp.Client) ([]byte, error) {
		raw, _, err := readWhole(c, file, maxImage)
		return raw, err
	})
}

var errChangedMeanwhile = errors.New("the file was changed on the server since you opened it")

// SaveTextFile writes into the existing file, which keeps its owner, mode and
// links. opened is the file as it was read; with force it may have changed.
func (m *Manager) SaveTextFile(ctx context.Context, id, file, text string, opened TextFile, force bool) (TextFile, error) {
	saved := TextFile{}
	if len(text) > maxTextFile {
		return saved, errors.New("the text is too large to save here")
	}
	if id == "" {
		if err := m.assertWritable(); err != nil {
			return saved, err
		}
		return withTimeout(ctx, func() (TextFile, error) { return saveLocalText(file, text, opened, force) })
	}
	err := m.change(ctx, id, path.Dir(file), path.Base(file), func(c *sftp.Client, full string) error {
		info, err := c.Stat(full)
		if err != nil {
			return err
		}
		if !force && (info.Size() != opened.Size || stamp(info.ModTime()) != opened.Modified) {
			return errChangedMeanwhile
		}
		f, err := c.OpenFile(full, os.O_WRONLY|os.O_TRUNC)
		if err != nil {
			return err
		}
		_, err = f.Write([]byte(text))
		if closeErr := f.Close(); err == nil {
			err = closeErr
		}
		if err == nil {
			if info, err = c.Stat(full); err == nil && info.Size() != int64(len(text)) {
				err = errors.New("the server kept only a part")
			}
		}
		if err != nil {
			return fmt.Errorf("the file may be incomplete, save it again: %v", fileProblem(explain(c, path.Dir(full), err)))
		}
		saved = TextFile{Size: info.Size(), Modified: stamp(info.ModTime())}
		return nil
	})
	return saved, err
}
