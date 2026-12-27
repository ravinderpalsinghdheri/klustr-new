package servers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// otherFiles is a file system that is not reached over SFTP: this computer or
// an FTP server. Paths are full and use slashes on every system.
type otherFiles interface {
	list(dir string) (FileListing, error)
	resolve(dir string) (string, error)
	home() string
	lstat(full string) (fs.FileInfo, error)
	mkdir(full string) error
	rename(from, to string) error
	isFull(p string) bool
}

// other returns the file system behind id, or nil when that is SFTP.
func (m *Manager) other(id string) (otherFiles, error) {
	if id == "" {
		return localFiles{}, nil
	}
	if !isLinkID(id) {
		return nil, nil
	}
	_, _, ftp, err := m.liveLink(id)
	if err != nil {
		return nil, err
	}
	if ftp == nil {
		return nil, nil
	}
	return ftp, nil
}

func withTimeout[T any](ctx context.Context, fn func() (T, error)) (T, error) {
	type answer struct {
		v   T
		err error
	}
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	ch := make(chan answer, 1)
	go func() {
		v, err := fn()
		ch <- answer{v, err}
	}()
	select {
	case a := <-ch:
		return a.v, fileProblem(a.err)
	case <-ctx.Done():
		var zero T
		return zero, errTooSlow
	}
}

func otherChild(o otherFiles, dir, name string) (string, error) {
	if !o.isFull(dir) {
		return "", errors.New("this is not a full path")
	}
	if err := checkName(name); err != nil {
		return "", err
	}
	return path.Join(dir, name), nil
}

// protects refuses the folders nobody means to rename or delete.
func protects(o otherFiles, dir, name string) error {
	real, err := o.resolve(dir)
	if err != nil {
		return err
	}
	full := path.Join(real, name)
	home := o.home()
	if real, err := o.resolve(home); err == nil {
		home = real
	}
	if slices.Contains(systemDirs, full) || full == home || strings.HasPrefix(home, full+"/") {
		return fmt.Errorf("%s is protected: the system needs this folder", full)
	}
	return nil
}

func otherFree(o otherFiles, full, name string) error {
	_, err := o.lstat(full)
	if err == nil {
		return fmt.Errorf("%s already exists", name)
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func createOther(o otherFiles, dir, name string) error {
	full, err := otherChild(o, dir, name)
	if err != nil {
		return err
	}
	if err := otherFree(o, full, name); err != nil {
		return err
	}
	return o.mkdir(full)
}

func createLocalFile(o otherFiles, dir, name string) error {
	full, err := otherChild(o, dir, name)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.FromSlash(full), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("%s already exists", name)
	}
	if err != nil {
		return err
	}
	return f.Close()
}

func readLocalText(file string) (TextFile, error) {
	full := filepath.FromSlash(file)
	if !filepath.IsAbs(full) {
		return TextFile{}, errors.New("this is not a full path")
	}
	// Opening a pipe would wait for its other end.
	info, err := os.Stat(full)
	if err != nil {
		return TextFile{}, err
	}
	if !info.Mode().IsRegular() {
		return TextFile{}, errors.New("this is not a regular file")
	}
	tooBig := fmt.Errorf("this file is larger than %d MB; open it with another application", maxTextFile>>20)
	if info.Size() > maxTextFile {
		return TextFile{}, tooBig
	}
	f, err := os.Open(full)
	if err != nil {
		return TextFile{}, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxTextFile+1))
	if err != nil {
		return TextFile{}, err
	}
	if len(raw) > maxTextFile {
		return TextFile{}, tooBig
	}
	return textOf(raw, info), nil
}

var errChangedHere = errors.New("the file was changed since you opened it")

// saveLocalText writes into the existing file, as SaveTextFile does on a server.
func saveLocalText(file, text string, opened TextFile, force bool) (TextFile, error) {
	full := filepath.FromSlash(file)
	if !filepath.IsAbs(full) {
		return TextFile{}, errors.New("this is not a full path")
	}
	info, err := os.Stat(full)
	if err != nil {
		return TextFile{}, err
	}
	if !info.Mode().IsRegular() {
		return TextFile{}, errors.New("this is not a regular file")
	}
	if !force && (info.Size() != opened.Size || stamp(info.ModTime()) != opened.Modified) {
		return TextFile{}, errChangedHere
	}
	f, err := os.OpenFile(full, os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		return TextFile{}, err
	}
	_, err = f.WriteString(text)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		info, err = os.Stat(full)
	}
	if err != nil {
		return TextFile{}, fmt.Errorf("the file may be incomplete, save it again: %w", err)
	}
	return TextFile{Size: info.Size(), Modified: stamp(info.ModTime())}, nil
}

func renameOther(o otherFiles, dir, name, newName string) error {
	from, err := otherChild(o, dir, name)
	if err != nil {
		return err
	}
	to, err := otherChild(o, dir, newName)
	if err != nil {
		return err
	}
	if err := protects(o, dir, name); err != nil {
		return err
	}
	if err := otherFree(o, to, newName); err != nil {
		return err
	}
	return o.rename(from, to)
}

type localFiles struct{}

func (localFiles) isFull(p string) bool { return filepath.IsAbs(filepath.FromSlash(p)) }

func (localFiles) home() string {
	home, _ := os.UserHomeDir()
	return filepath.ToSlash(home)
}

func (localFiles) resolve(dir string) (string, error) {
	real, err := filepath.EvalSymlinks(filepath.FromSlash(dir))
	return filepath.ToSlash(real), err
}

func (localFiles) lstat(full string) (fs.FileInfo, error) { return os.Lstat(filepath.FromSlash(full)) }
func (localFiles) mkdir(full string) error                { return os.Mkdir(filepath.FromSlash(full), 0o755) }
func (localFiles) rename(from, to string) error {
	return os.Rename(filepath.FromSlash(from), filepath.FromSlash(to))
}

func (l localFiles) list(dir string) (FileListing, error) {
	if dir == "" {
		dir = l.home()
	}
	listing := FileListing{Path: filepath.ToSlash(filepath.Clean(filepath.FromSlash(dir))), Entries: []FileEntry{}}
	if !l.isFull(dir) {
		return listing, errors.New("this is not a full path")
	}
	infos, err := localSource{listing.Path}.ReadDir(".")
	if err != nil {
		if info, statErr := os.Stat(filepath.FromSlash(listing.Path)); statErr == nil && !info.IsDir() {
			err = errNotAFolder
		}
		return listing, err
	}
	for _, info := range infos {
		e := entryOf(info)
		if e.Type == FileTypeLink {
			full := filepath.Join(filepath.FromSlash(listing.Path), e.Name)
			e.Target, _ = os.Readlink(full)
			if to, err := os.Stat(full); err == nil {
				e.ToDir = to.IsDir()
			}
		}
		listing.Entries = append(listing.Entries, e)
	}
	return listing, nil
}

// An eraser is a folder things are deleted from. Links are never followed.
type eraser interface {
	Lstat(rel string) (fs.FileInfo, error)
	ReadDir(rel string) ([]fs.FileInfo, error)
	Remove(rel string) error
	RemoveDir(rel string) error
	Close() error
}

type localEraser struct{ localSource }

func (p localEraser) Lstat(rel string) (fs.FileInfo, error) { return os.Lstat(p.at(rel)) }
func (p localEraser) Remove(rel string) error               { return os.Remove(p.at(rel)) }
func (p localEraser) RemoveDir(rel string) error            { return os.Remove(p.at(rel)) }

func (m *Manager) openEraser(ctx context.Context, id, dir string) (eraser, error) {
	if id == "" {
		return localEraser{localSource{filepath.FromSlash(dir)}}, nil
	}
	if ftp, err := m.ftpPlace(ctx, id, dir); ftp != nil || err != nil {
		return ftp, err
	}
	return m.openPlace(ctx, id, dir)
}

// ftpPlace returns nil without an error when id is reached over SFTP.
func (m *Manager) ftpPlace(ctx context.Context, id, dir string) (*ftpPlace, error) {
	if !isLinkID(id) {
		return nil, nil
	}
	_, _, ftp, err := m.liveLink(id)
	if err != nil || ftp == nil {
		return nil, err
	}
	return ftp.place(ctx, dir), nil
}

// foundFile is a fs.FileInfo made from what a listing said.
type foundFile struct {
	name string
	size int64
	mode fs.FileMode
	at   time.Time
	link string
}

func (f foundFile) Name() string       { return f.name }
func (f foundFile) Size() int64        { return f.size }
func (f foundFile) Mode() fs.FileMode  { return f.mode }
func (f foundFile) ModTime() time.Time { return f.at }
func (f foundFile) IsDir() bool        { return f.mode.IsDir() }
func (f foundFile) Sys() any           { return nil }
