package servers

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"time"

	"github.com/pkg/sftp"
)

// A source is a folder files are read from and a target one they are written
// to. Paths are relative to the folder and use slashes on every system.
type source interface {
	Stat(rel string) (fs.FileInfo, error)
	ReadDir(rel string) ([]fs.FileInfo, error)
	Readlink(rel string) (string, error)
	Open(rel string) (readerAt, error)
	io.Closer
}

type target interface {
	Lstat(rel string) (fs.FileInfo, error)
	Stat(rel string) (fs.FileInfo, error)
	Mkdir(rel string) error
	// OpenPart opens a file for writing, creating it unless resume is set.
	OpenPart(rel string, resume bool) (writerAt, error)
	Chmod(rel string, mode fs.FileMode) error
	Chtimes(rel string, at time.Time) error
	// Replace moves old over whatever file is at new.
	Replace(old, new string) error
	// Place moves old to new, which must not exist.
	Place(old, new string) error
	Symlink(to, rel string) error
	Remove(rel string) error
	io.Closer
}

type readerAt interface {
	io.ReaderAt
	io.Closer
}

type writerAt interface {
	io.WriterAt
	io.Closer
}

type remotePlace struct {
	c   *sftp.Client
	dir string
}

func (p remotePlace) at(rel string) string                      { return path.Join(p.dir, rel) }
func (p remotePlace) Stat(rel string) (fs.FileInfo, error)      { return p.c.Stat(p.at(rel)) }
func (p remotePlace) Lstat(rel string) (fs.FileInfo, error)     { return p.c.Lstat(p.at(rel)) }
func (p remotePlace) ReadDir(rel string) ([]fs.FileInfo, error) { return p.c.ReadDir(p.at(rel)) }
func (p remotePlace) Readlink(rel string) (string, error)       { return p.c.ReadLink(p.at(rel)) }
func (p remotePlace) Open(rel string) (readerAt, error)         { return p.c.Open(p.at(rel)) }
func (p remotePlace) Mkdir(rel string) error                    { return p.c.Mkdir(p.at(rel)) }
func (p remotePlace) Remove(rel string) error                   { return p.c.Remove(p.at(rel)) }
func (p remotePlace) Symlink(to, rel string) error              { return p.c.Symlink(to, p.at(rel)) }
func (p remotePlace) Close() error                              { return p.c.Close() }
func (p remotePlace) Chmod(rel string, mode fs.FileMode) error  { return p.c.Chmod(p.at(rel), mode) }
func (p remotePlace) Chtimes(rel string, at time.Time) error    { return p.c.Chtimes(p.at(rel), at, at) }

func (p remotePlace) OpenPart(rel string, resume bool) (writerAt, error) {
	flags := os.O_WRONLY
	if !resume {
		flags |= os.O_CREATE | os.O_EXCL
	}
	return p.c.OpenFile(p.at(rel), flags)
}

func (p remotePlace) Replace(old, new string) error {
	err := p.c.PosixRename(p.at(old), p.at(new))
	var status *sftp.StatusError
	if errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxOpUnsupported {
		// A server without the extension only renames to a free name.
		if err := p.c.Remove(p.at(new)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return p.c.Rename(p.at(old), p.at(new))
	}
	return err
}

func (p remotePlace) Place(old, new string) error { return p.c.Rename(p.at(old), p.at(new)) }

type localSource struct{ dir string }

func (p localSource) at(rel string) string                 { return filepath.Join(p.dir, filepath.FromSlash(rel)) }
func (p localSource) Stat(rel string) (fs.FileInfo, error) { return os.Stat(p.at(rel)) }
func (p localSource) Readlink(rel string) (string, error)  { return os.Readlink(p.at(rel)) }
func (p localSource) Open(rel string) (readerAt, error)    { return os.Open(p.at(rel)) }
func (p localSource) Close() error                         { return nil }

func (p localSource) ReadDir(rel string) ([]fs.FileInfo, error) {
	entries, err := os.ReadDir(p.at(rel))
	infos := make([]fs.FileInfo, 0, len(entries))
	for _, e := range entries {
		// A file deleted since is no longer there to copy.
		if info, err := e.Info(); err == nil {
			infos = append(infos, info)
		}
	}
	return infos, err
}

// localTarget writes through an os.Root, so that nothing a server names, links
// included, lands outside the folder the user chose.
type localTarget struct{ root *os.Root }

func (p localTarget) Lstat(rel string) (fs.FileInfo, error) {
	return p.root.Lstat(filepath.FromSlash(rel))
}
func (p localTarget) Stat(rel string) (fs.FileInfo, error) {
	return p.root.Stat(filepath.FromSlash(rel))
}
func (p localTarget) Mkdir(rel string) error { return p.root.Mkdir(filepath.FromSlash(rel), 0o700) }
func (p localTarget) Symlink(to, rel string) error {
	return p.root.Symlink(to, filepath.FromSlash(rel))
}
func (p localTarget) Remove(rel string) error { return p.root.Remove(filepath.FromSlash(rel)) }
func (p localTarget) Close() error            { return p.root.Close() }

func (p localTarget) Chmod(rel string, mode fs.FileMode) error {
	return p.root.Chmod(filepath.FromSlash(rel), mode)
}

func (p localTarget) Chtimes(rel string, at time.Time) error {
	return p.root.Chtimes(filepath.FromSlash(rel), at, at)
}

func (p localTarget) OpenPart(rel string, resume bool) (writerAt, error) {
	flags := os.O_WRONLY
	if !resume {
		flags |= os.O_CREATE | os.O_EXCL
	}
	return p.root.OpenFile(filepath.FromSlash(rel), flags, 0o600)
}

func (p localTarget) Replace(old, new string) error {
	return p.root.Rename(filepath.FromSlash(old), filepath.FromSlash(new))
}

func (p localTarget) Place(old, new string) error {
	if _, err := p.Lstat(new); err == nil {
		return fs.ErrExist
	}
	return p.Replace(old, new)
}

func (p remotePlace) RemoveDir(rel string) error { return p.c.RemoveDirectory(p.at(rel)) }

// openPlace opens a channel of its own, so a transfer does not hold up
// browsing. id "" is this computer.
func (m *Manager) openPlace(ctx context.Context, id, dir string) (remotePlace, error) {
	client, _, err := m.liveClient(id)
	if err != nil {
		return remotePlace{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	c, err := openSFTP(ctx, client)
	return remotePlace{c, dir}, err
}

func (m *Manager) openSource(ctx context.Context, id, dir string) (source, error) {
	if id == "" {
		return localSource{dir}, nil
	}
	if ftp, err := m.ftpPlace(ctx, id, dir); ftp != nil || err != nil {
		return ftp, err
	}
	return m.openPlace(ctx, id, dir)
}

func (m *Manager) openTarget(ctx context.Context, id, dir string) (target, error) {
	if id == "" {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return nil, err
		}
		return localTarget{root}, nil
	}
	if ftp, err := m.ftpPlace(ctx, id, dir); ftp != nil || err != nil {
		return ftp, err
	}
	return m.openPlace(ctx, id, dir)
}
