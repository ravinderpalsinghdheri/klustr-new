package servers

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	TransferCompress = "compress"
	TransferExtract  = "extract"

	formatZip   = "zip"
	formatTar   = "tar"
	formatTarGz = "tar.gz"
)

func archiveFormat(name string) string {
	name = strings.ToLower(name)
	switch {
	case strings.HasSuffix(name, ".zip"):
		return formatZip
	case strings.HasSuffix(name, ".tar"):
		return formatTar
	case strings.HasSuffix(name, ".tar.gz"), strings.HasSuffix(name, ".tgz"):
		return formatTarGz
	}
	return ""
}

// CompressFiles packs names into the new archive toDir/archive, on the same
// computer. It runs like a transfer. With replace it takes the place of a file
// that has this name, once it is whole.
func (m *Manager) CompressFiles(ctx context.Context, id, dir string, names []string, toDir, archive string, replace bool) (Transfer, error) {
	if len(names) == 0 {
		return Transfer{}, errors.New("nothing is selected")
	}
	if archiveFormat(archive) == "" {
		return Transfer{}, errors.New("the name must end in .zip, .tar or .tar.gz")
	}
	r := TransferRequest{FromID: id, FromDir: dir, Names: names, ToID: id, ToDir: toDir, Archive: archive}
	if replace {
		r.OnConflict = ConflictReplace
	}
	return m.startArchive(ctx, TransferCompress, r)
}

// ExtractArchive unpacks an archive into the new folder toDir/folder.
func (m *Manager) ExtractArchive(ctx context.Context, id, dir, name, toDir, folder string) (Transfer, error) {
	if archiveFormat(name) == "" {
		return Transfer{}, errors.New("only .zip, .tar and .tar.gz archives can be extracted")
	}
	return m.startArchive(ctx, TransferExtract, TransferRequest{FromID: id, FromDir: dir, Names: []string{name}, ToID: id, ToDir: toDir, Archive: folder})
}

func (m *Manager) startArchive(ctx context.Context, kind string, r TransferRequest) (Transfer, error) {
	if err := m.assertWritable(); err != nil {
		return Transfer{}, err
	}
	for _, name := range append([]string{r.Archive}, r.Names...) {
		if err := checkName(name); err != nil {
			return Transfer{}, err
		}
	}
	if o, err := m.other(r.FromID); err != nil {
		return Transfer{}, err
	} else if _, isFTP := o.(*ftpLink); isFTP {
		return Transfer{}, errors.New("FTP cannot compress or extract files; use SFTP")
	}
	for _, dir := range []*string{&r.FromDir, &r.ToDir} {
		if !(localFiles{}).isFull(*dir) && !path.IsAbs(*dir) {
			return Transfer{}, errors.New("this is not a full path")
		}
		real, err := m.resolveDir(ctx, r.FromID, *dir)
		if err != nil {
			return Transfer{}, fmt.Errorf("%s: %w", *dir, fileProblem(err))
		}
		*dir = real
	}
	if kind == TransferCompress {
		for _, name := range r.Names {
			if from := path.Join(r.FromDir, name); r.ToDir == from || strings.HasPrefix(r.ToDir, from+"/") {
				return Transfer{}, fmt.Errorf("the archive cannot be made inside %s, which goes into it", name)
			} else if from == path.Join(r.ToDir, r.Archive) {
				return Transfer{}, fmt.Errorf("%s goes into the archive itself; choose another name", name)
			}
		}
	}
	to, err := m.openTarget(ctx, r.ToID, r.ToDir)
	if err != nil {
		return Transfer{}, fileProblem(err)
	}
	defer to.Close()
	if _, err := settleArchive(to, r); err != nil {
		return Transfer{}, err
	}
	if err := mayWrite(to); err != nil {
		return Transfer{}, fmt.Errorf("cannot write in %s: %w", r.ToDir, fileProblem(err))
	}
	return m.addTransfer(ctx, kind, r)
}

// mayWrite tries it with an empty file, as permission bits do not tell all.
func mayWrite(to target) error {
	name := ".nemesis-" + newID() + ".part"
	f, err := to.OpenPart(name, false)
	if err != nil {
		return err
	}
	return errors.Join(f.Close(), to.Remove(name))
}

// settleArchive says whether the result takes the place of a file.
func settleArchive(to target, r TransferRequest) (replace bool, err error) {
	if r.OnConflict != ConflictReplace {
		return false, freeName(to, r.Archive)
	}
	info, err := to.Lstat(r.Archive)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err == nil && !info.Mode().IsRegular() {
		err = fmt.Errorf("%s is not a file, so it is not replaced", r.Archive)
	}
	return err == nil, fileProblem(err)
}

func freeName(to target, name string) error {
	if _, err := to.Lstat(name); err == nil {
		return fmt.Errorf("%s already exists", name)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fileProblem(err)
	}
	return nil
}

// runArchive works next to the final name and moves the result there once it
// is whole.
func (m *Manager) runArchive(ctx context.Context, t *transfer, kind string, r TransferRequest) (err error) {
	to, err := m.openTarget(ctx, r.ToID, r.ToDir)
	if err != nil {
		return err
	}
	defer to.Close()
	defer context.AfterFunc(ctx, func() { _ = to.Close() })()
	// Someone may have taken the name while this waited.
	replace, err := settleArchive(to, r)
	if err != nil {
		return err
	}
	t.update(func(i *Transfer) {
		i.Counting, i.Note = true, ""
		i.DoneBytes, i.TotalBytes, i.DoneItems, i.TotalItems = 0, 0, 0, 0
	})
	part := ".nemesis-" + newID() + ".part"
	defer func() {
		if err != nil {
			m.dropArchive(r, part)
			if remote, ok := to.(remotePlace); ok && ctx.Err() == nil {
				err = explain(remote.c, remote.dir, err)
			}
		}
	}()
	missing := ""
	if r.FromID != "" {
		if missing, err = m.archiveThere(ctx, t, kind, r, part); err != nil {
			return err
		}
	}
	if r.FromID == "" || missing != "" {
		if missing != "" {
			t.update(func(i *Transfer) {
				i.Note = "Data passes through this computer: " + missing
				i.Counting = true
			})
		}
		if err := m.archiveHere(ctx, t, kind, r, to, part); err != nil {
			return err
		}
	}
	t.update(func(i *Transfer) { i.Counting, i.Current = false, r.Archive })
	if replace {
		err = to.Replace(part, r.Archive)
	} else {
		err = to.Place(part, r.Archive)
	}
	if err != nil {
		if !replace && (errors.Is(err, fs.ErrExist) || freeName(to, r.Archive) != nil) {
			return fmt.Errorf("%s was made by someone else meanwhile", r.Archive)
		}
		return err
	}
	t.update(func(i *Transfer) { i.DoneBytes, i.DoneItems = i.TotalBytes, i.TotalItems })
	return nil
}

// dropArchive deletes what an unfinished run left. Without a connection the
// script on the server has done it.
func (m *Manager) dropArchive(r TransferRequest, part string) {
	ctx, cancel := context.WithTimeout(context.Background(), filesTimeout)
	defer cancel()
	place, err := m.openEraser(ctx, r.ToID, r.ToDir)
	if err != nil {
		return
	}
	defer place.Close()
	defer context.AfterFunc(ctx, func() { _ = place.Close() })()
	var remove func(rel string, info fs.FileInfo)
	remove = func(rel string, info fs.FileInfo) {
		if !info.IsDir() {
			_ = place.Remove(rel)
			return
		}
		children, _ := place.ReadDir(rel)
		for _, child := range children {
			if checkName(child.Name()) == nil {
				remove(path.Join(rel, child.Name()), child)
			}
		}
		_ = place.RemoveDir(rel)
	}
	if info, err := place.Lstat(part); err == nil {
		remove(part, info)
	}
}

type archiveSource interface {
	source
	Lstat(rel string) (fs.FileInfo, error)
}

// archiveHere does the work in this process: on this computer, or over SFTP
// when the server cannot.
func (m *Manager) archiveHere(ctx context.Context, t *transfer, kind string, r TransferRequest, to target, part string) error {
	place, err := m.openEraser(ctx, r.FromID, r.FromDir)
	if err != nil {
		return err
	}
	from, ok := place.(archiveSource)
	if !ok {
		return errors.New("this place cannot be read")
	}
	defer from.Close()
	defer context.AfterFunc(ctx, func() { _ = from.Close() })()
	if kind == TransferExtract {
		return t.unpack(ctx, from, r.Names[0], to, part)
	}
	return t.pack(ctx, from, r.Names, to, part, archiveFormat(r.Archive))
}

// counted passes data on and counts it, until ctx ends.
type counted struct {
	ctx context.Context
	t   *transfer
	r   io.Reader
}

func (c counted) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := c.r.Read(p)
	c.t.update(func(i *Transfer) { i.DoneBytes += int64(n) })
	return n, err
}

type packed struct {
	rel  string
	info fs.FileInfo
	link string
}

// listForArchive finds everything below names. Links go in as links.
func (t *transfer) listForArchive(ctx context.Context, from archiveSource, names []string) ([]packed, error) {
	var all []packed
	var walk func(rel string, info fs.FileInfo) error
	walk = func(rel string, info fs.FileInfo) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		p := packed{rel: rel, info: info}
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			link, err := from.Readlink(rel)
			if err != nil {
				return fmt.Errorf("%s: %w", rel, fileProblem(err))
			}
			p.link = filepath.ToSlash(link)
		case !info.IsDir() && !info.Mode().IsRegular():
			t.remark(rel + ": left out, it is a pipe, socket or device")
			return nil
		}
		all = append(all, p)
		if !info.IsDir() {
			t.update(func(i *Transfer) {
				i.TotalItems++
				if info.Mode().IsRegular() {
					i.TotalBytes += info.Size()
				}
			})
			return nil
		}
		children, err := from.ReadDir(rel)
		if err != nil {
			return fmt.Errorf("%s: %w", rel, fileProblem(err))
		}
		for _, child := range children {
			if err := checkName(child.Name()); err != nil {
				return err
			}
			if err := walk(path.Join(rel, child.Name()), child); err != nil {
				return err
			}
		}
		return nil
	}
	for _, name := range names {
		info, err := from.Lstat(name)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, fileProblem(err))
		}
		if err := walk(name, info); err != nil {
			return nil, err
		}
	}
	return all, nil
}

// remark notes something that does not make the whole fail.
func (t *transfer) remark(text string) {
	t.update(func(i *Transfer) {
		i.SkippedItems++
		if len(i.Problems) < maxProblems {
			i.Problems = append(i.Problems, text)
		}
	})
}

func (t *transfer) pack(ctx context.Context, from archiveSource, names []string, to target, part, format string) error {
	all, err := t.listForArchive(ctx, from, names)
	if err != nil {
		return err
	}
	t.update(func(i *Transfer) { i.Counting = false })
	file, err := to.OpenPart(part, false)
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if !closed {
			_ = file.Close()
		}
	}()
	out := bufio.NewWriterSize(io.NewOffsetWriter(file, 0), blockSize)
	var add func(p packed) (io.Writer, error)
	finish := func() error { return nil }
	if format == formatZip {
		z := zip.NewWriter(out)
		finish = z.Close
		add = func(p packed) (io.Writer, error) {
			h, err := zip.FileInfoHeader(p.info)
			if err != nil {
				return nil, err
			}
			if h.Name = p.rel; p.info.IsDir() {
				h.Name += "/"
			} else if p.link == "" {
				h.Method = zip.Deflate
			}
			w, err := z.CreateHeader(h)
			if err == nil && p.link != "" {
				_, err = io.WriteString(w, p.link)
			}
			return w, err
		}
	} else {
		raw := io.Writer(out)
		var gz *gzip.Writer
		if format == formatTarGz {
			gz = gzip.NewWriter(out)
			raw = gz
		}
		tw := tar.NewWriter(raw)
		finish = func() error {
			if err := tw.Close(); err != nil || gz == nil {
				return err
			}
			return gz.Close()
		}
		add = func(p packed) (io.Writer, error) {
			h, err := tar.FileInfoHeader(p.info, p.link)
			if err != nil {
				return nil, err
			}
			if h.Name = p.rel; p.info.IsDir() {
				h.Name += "/"
			}
			return tw, tw.WriteHeader(h)
		}
	}
	buf := make([]byte, blockSize)
	for _, p := range all {
		t.update(func(i *Transfer) { i.Current = p.rel })
		w, err := add(p)
		if err != nil {
			return fmt.Errorf("%s: %w", p.rel, err)
		}
		if p.info.IsDir() {
			continue
		}
		if p.info.Mode().IsRegular() {
			if err := t.packFile(ctx, from, p, w, buf); err != nil {
				return err
			}
		}
		t.update(func(i *Transfer) { i.DoneItems++ })
	}
	if err := finish(); err != nil {
		return err
	}
	if err := out.Flush(); err != nil {
		return err
	}
	closed = true
	if err := file.Close(); err != nil {
		return err
	}
	_ = to.Chmod(part, 0o644)
	return ctx.Err()
}

func (t *transfer) packFile(ctx context.Context, from source, p packed, w io.Writer, buf []byte) error {
	f, err := from.Open(p.rel)
	if err != nil {
		return fmt.Errorf("%s: %w", p.rel, fileProblem(err))
	}
	defer f.Close()
	n, err := io.CopyBuffer(struct{ io.Writer }{w}, counted{ctx, t, io.NewSectionReader(f, 0, p.info.Size())}, buf)
	if err != nil {
		if isLost(err) || ctx.Err() != nil {
			return err
		}
		return fmt.Errorf("%s: %w", p.rel, err)
	}
	if n != p.info.Size() {
		return fmt.Errorf("%s changed while it was read", p.rel)
	}
	return nil
}

// insideArchive cleans a name from an archive and refuses one that leads out
// of the folder it is unpacked to.
func insideArchive(name string) (string, error) {
	clean := strings.TrimLeft(name, "/")
	if slices.Contains(strings.Split(clean, "/"), "..") || strings.Contains(clean, "\x00") {
		return "", fmt.Errorf("this archive is not safe: %q leads out of the folder", name)
	}
	return path.Clean(clean), nil
}

type linker interface{ Link(old, new string) error }

func (p remotePlace) Link(old, new string) error { return p.c.Link(p.at(old), p.at(new)) }
func (p localTarget) Link(old, new string) error {
	return p.root.Link(filepath.FromSlash(old), filepath.FromSlash(new))
}

type unpacker struct {
	t       *transfer
	ctx     context.Context
	to      target
	part    string
	made    map[string]bool
	files   map[string]bool
	folders []packedDir
	links   [][2]string
	buf     []byte
}

type packedDir struct {
	rel  string
	mode fs.FileMode
	at   time.Time
}

func (u *unpacker) folder(rel string) error {
	if rel == "." || u.made[rel] {
		return nil
	}
	if err := u.folder(path.Dir(rel)); err != nil {
		return err
	}
	if err := u.to.Mkdir(path.Join(u.part, rel)); err != nil {
		return fmt.Errorf("%s: %w", rel, err)
	}
	// Private and writable until everything is in it.
	_ = u.to.Chmod(path.Join(u.part, rel), 0o700)
	u.made[rel] = true
	u.folders = append(u.folders, packedDir{rel: rel, mode: 0o755})
	return nil
}

// entry unpacks one item. Links are only made at the end, so that nothing is
// written through one.
func (u *unpacker) entry(name string, mode fs.FileMode, at time.Time, link string, hard bool, data io.Reader) error {
	if err := u.ctx.Err(); err != nil {
		return err
	}
	rel, err := insideArchive(name)
	if err != nil {
		return err
	}
	u.t.update(func(i *Transfer) { i.Current = rel })
	if rel == "." {
		return nil
	}
	if mode.IsDir() {
		if err := u.folder(rel); err != nil {
			return err
		}
		u.folders = append(u.folders, packedDir{rel, mode.Perm() &^ 0o022, at})
		return nil
	}
	if err := u.folder(path.Dir(rel)); err != nil {
		return err
	}
	full := path.Join(u.part, rel)
	switch {
	case hard:
		from, err := insideArchive(link)
		if err != nil {
			return err
		}
		l, ok := u.to.(linker)
		if !ok {
			return fmt.Errorf("%s: links cannot be made here", rel)
		}
		return l.Link(path.Join(u.part, from), full)
	case mode&fs.ModeSymlink != 0:
		u.links = append(u.links, [2]string{link, full})
		return nil
	}
	if u.files[rel] {
		// The later one of two with the same name counts, as with tar.
		if err := u.to.Remove(full); err != nil {
			return err
		}
	}
	f, err := u.to.OpenPart(full, false)
	if err != nil {
		return fmt.Errorf("%s: %w", rel, err)
	}
	u.files[rel] = true
	_, err = io.CopyBuffer(struct{ io.Writer }{io.NewOffsetWriter(f, 0)}, data, u.buf)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		if isLost(err) && !errors.Is(err, io.ErrUnexpectedEOF) || u.ctx.Err() != nil {
			return err
		}
		return fmt.Errorf("%s: %w", rel, brokenArchive(err))
	}
	_ = u.to.Chmod(full, mode.Perm()&^0o022)
	if !at.IsZero() {
		_ = u.to.Chtimes(full, at)
	}
	u.t.update(func(i *Transfer) { i.DoneItems++ })
	return nil
}

func brokenArchive(err error) error {
	if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) || errors.Is(err, zip.ErrChecksum) ||
		errors.Is(err, zip.ErrFormat) || errors.Is(err, gzip.ErrChecksum) || errors.Is(err, gzip.ErrHeader) || errors.Is(err, tar.ErrHeader) {
		return errors.New("the archive is damaged or not of the type its name says")
	}
	return err
}

func (t *transfer) unpack(ctx context.Context, from archiveSource, name string, to target, part string) error {
	info, err := from.Stat(name)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("this is not a regular file")
	}
	file, err := from.Open(name)
	if err != nil {
		return err
	}
	defer file.Close()
	t.update(func(i *Transfer) { i.Counting, i.TotalBytes = false, info.Size() })
	u := &unpacker{t: t, ctx: ctx, to: to, part: part, made: map[string]bool{}, files: map[string]bool{}, buf: make([]byte, blockSize)}
	if err := to.Mkdir(part); err != nil {
		return err
	}
	if format := archiveFormat(name); format == formatZip {
		err = u.zip(file, info.Size())
	} else {
		err = u.tar(file, info.Size(), format == formatTarGz)
	}
	if err != nil {
		return err
	}
	for _, link := range u.links {
		if err := to.Symlink(link[0], link[1]); err != nil {
			return fmt.Errorf("%s: %w", strings.TrimPrefix(link[1], part+"/"), err)
		}
	}
	for _, d := range slices.Backward(u.folders) {
		if !d.at.IsZero() {
			_ = to.Chtimes(path.Join(part, d.rel), d.at)
		}
	}
	// What an archive says about a folder comes after the default for it.
	modes := map[string]fs.FileMode{}
	for _, d := range u.folders {
		modes[d.rel] = d.mode
	}
	for _, d := range slices.Backward(u.folders) {
		_ = to.Chmod(path.Join(part, d.rel), modes[d.rel])
	}
	_ = to.Chmod(part, 0o755)
	return ctx.Err()
}

func (u *unpacker) zip(file io.ReaderAt, size int64) error {
	z, err := zip.NewReader(file, size)
	if err != nil {
		return brokenArchive(err)
	}
	for _, e := range z.File {
		if e.Flags&1 != 0 {
			return errors.New("this archive has a password; extract it in a terminal")
		}
		name := e.Name
		if !strings.Contains(name, "/") {
			// Some programs on Windows write its own separator.
			name = strings.ReplaceAll(name, "\\", "/")
		}
		mode := e.Mode()
		if strings.HasSuffix(name, "/") {
			mode |= fs.ModeDir
		}
		r, err := e.Open()
		if err != nil {
			return fmt.Errorf("%s: %w", e.Name, brokenArchive(err))
		}
		link := ""
		if mode&fs.ModeSymlink != 0 {
			raw, err := io.ReadAll(io.LimitReader(r, 4096))
			if err != nil {
				return brokenArchive(err)
			}
			link = string(raw)
		}
		if mode.IsRegular() && mode.Perm() == 0 {
			mode = 0o644
		}
		err = u.entry(name, mode, e.Modified, link, false, r)
		_ = r.Close()
		if err != nil {
			return err
		}
		u.t.update(func(i *Transfer) { i.DoneBytes += int64(e.CompressedSize64) })
	}
	return nil
}

func (u *unpacker) tar(file io.ReaderAt, size int64, packed bool) error {
	var raw io.Reader = bufio.NewReaderSize(counted{u.ctx, u.t, io.NewSectionReader(file, 0, size)}, blockSize)
	if packed {
		gz, err := gzip.NewReader(raw)
		if err != nil {
			return brokenArchive(err)
		}
		raw = gz
	}
	for tr := tar.NewReader(raw); ; {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			// The checksum comes after the last item.
			_, err := io.Copy(io.Discard, raw)
			return brokenArchive(err)
		}
		if err != nil {
			return brokenArchive(err)
		}
		mode := h.FileInfo().Mode()
		switch h.Typeflag {
		case tar.TypeReg, tar.TypeDir, tar.TypeSymlink, tar.TypeLink, tar.TypeGNUSparse:
			if h.Typeflag == tar.TypeLink {
				mode = mode.Perm()
			}
			if err := u.entry(h.Name, mode, h.ModTime, h.Linkname, h.Typeflag == tar.TypeLink, tr); err != nil {
				return err
			}
		case tar.TypeXGlobalHeader:
		default:
			u.t.remark(h.Name + ": left out, it is a pipe or device")
		}
	}
}
