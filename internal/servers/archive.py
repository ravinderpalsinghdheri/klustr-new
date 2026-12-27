import os, stat, sys, time, zipfile

done = 0
said = 0.0


def count(n):
    global done, said
    done += n
    if time.time() - said > 0.5:
        said = time.time()
        print("klustr:at %d" % done, flush=True)


def fail(text):
    text = text.encode("utf-8", "replace").decode("utf-8")
    sys.stderr.buffer.write((text + "\n").encode("utf-8"))
    sys.exit(2)


def pack(part, names):
    out = zipfile.ZipFile(open(part, "xb"), "w", zipfile.ZIP_DEFLATED, allowZip64=True)

    def add(rel):
        st = os.lstat(rel)
        info = zipfile.ZipInfo(rel, max(time.localtime(st.st_mtime)[:6], (1980, 1, 1, 0, 0, 0)))
        info.create_system = 3
        info.external_attr = (st.st_mode & 0xFFFF) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        if stat.S_ISLNK(st.st_mode):
            out.writestr(info, os.fsencode(os.readlink(rel)))
        elif stat.S_ISDIR(st.st_mode):
            info.filename += "/"
            info.external_attr |= 0x10
            info.compress_type = zipfile.ZIP_STORED
            out.writestr(info, b"")
            for name in sorted(os.listdir(rel)):
                add(rel + "/" + name)
        elif stat.S_ISREG(st.st_mode):
            info.file_size = st.st_size
            with open(rel, "rb") as src, out.open(info, "w", force_zip64=st.st_size >= 1 << 30) as dst:
                while True:
                    data = src.read(1 << 20)
                    if not data:
                        break
                    dst.write(data)
                    count(len(data))
        else:
            print("klustr:skip " + rel.replace("\n", " "), flush=True)

    for name in names:
        add(name)
    out.close()
    out.fp and out.fp.close()


def unpack(archive, part):
    os.mkdir(part)
    dirs, links = [], []
    with zipfile.ZipFile(archive) as z:
        for info in z.infolist():
            if info.flag_bits & 1:
                fail("this archive has a password; extract it in a terminal")
            name = info.filename if "/" in info.filename else info.filename.replace("\\", "/")
            names = [p for p in name.split("/") if p not in ("", ".")]
            if ".." in names:
                fail("this archive is not safe: %r leads out of the folder" % info.filename)
            if not names:
                continue
            full = os.path.join(part, *names)
            mode = info.external_attr >> 16
            when = time.mktime(info.date_time + (0, 0, -1)) if info.date_time[1] and info.date_time[2] else None
            if name.endswith("/") or stat.S_ISDIR(mode):
                os.makedirs(full, exist_ok=True)
                dirs.append((full, mode & 0o755 or 0o755, when))
                continue
            os.makedirs(os.path.dirname(full), exist_ok=True)
            if stat.S_ISLNK(mode):
                links.append((z.read(info), full))
                continue
            with z.open(info) as src, open(full, "wb") as dst:
                while True:
                    data = src.read(1 << 20)
                    if not data:
                        break
                    dst.write(data)
            count(info.compress_size)
            os.chmod(full, mode & 0o755 or 0o644)
            if when is not None:
                os.utime(full, (when, when))
    # Links come last, so that nothing is written through one.
    for to, full in links:
        os.symlink(to, os.fsencode(full))
    for full, mode, when in reversed(dirs):
        if when is not None:
            os.utime(full, (when, when))
        os.chmod(full, mode)


try:
    if sys.argv[1] == "pack":
        pack(sys.argv[2], sys.argv[3:])
    else:
        unpack(sys.argv[2], sys.argv[3])
except OSError as e:
    fail("%s: %s" % (e.filename or "the archive", e.strerror or e))
except (zipfile.BadZipFile, EOFError):
    fail("the archive is damaged or not of the type its name says")
except (NotImplementedError, RuntimeError, ValueError, UnicodeError) as e:
    fail(str(e))
