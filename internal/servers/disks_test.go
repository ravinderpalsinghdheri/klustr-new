package servers

import (
	"strings"
	"testing"
)

func TestParseDisks(t *testing.T) {
	st := probed(`disk /dev/sdb1 ext4 1000 450 550 45% /data
disk /dev/sda1 ext4 1000 190 810 19% /
disk /dev/sda2 ext4 100 15 85 15% /boot
disk /dev/sda3 vfat 100 6 94 6% /boot/efi
disk /dev/sdb1 ext4 1000 450 550 45% /srv/bind
disk /dev/sdd1 xfs 1000 720 280 72% /mnt/my  backup
disk tank/home zfs 1000 1 999 1% /tank/home
disk s3fs fuse.s3fs 1000 1 999 1% /s3/a
disk s3fs fuse.s3fs 1000 1 999 1% /s3/b
disk tmpfs tmpfs 1000 1 999 1% /run
disk /dev/loop3 squashfs 1000 1000 0 100% /snap/x/1
disk overlay overlay 1000 190 810 19% /var/lib/docker/overlay2/a/merged
disk none proc 0 0 0 - /proc
dferr df: /mnt/broken: Input/output error
dferr df: '/mnt/old disk': Transport endpoint is not connected
dferr df: /root/private: Permission denied
netmount /mnt/nas\040one
`)
	got := []string{}
	for _, d := range st.Disks {
		got = append(got, d.Mount+"|"+d.Problem)
	}
	want := "/|, /boot|, /boot/efi|, /data|, /mnt/broken|Input/output error, /mnt/my  backup|, /mnt/nas one|Not responding, " +
		"/mnt/old disk|Transport endpoint is not connected, /s3/a|, /s3/b|, /tank/home|"
	if strings.Join(got, ", ") != want {
		t.Errorf("disks:\n%s\nwant\n%s", strings.Join(got, ", "), want)
	}
	if d := st.Disks[3]; d.Percent != 45 || d.TotalBytes != 1000<<10 || d.UsedBytes != 450<<10 || d.AvailBytes != 550<<10 || d.Device != "/dev/sdb1" || d.FSType != "ext4" {
		t.Errorf("/data = %+v", d)
	}
	if d := st.Disks[4]; d.Percent != -1 {
		t.Errorf("a broken disk = %+v", d)
	}
}

func TestDisksComeAndGo(t *testing.T) {
	ts := newTestServer(t)
	list := func(lines ...string) {
		ts.stub(t, "df", "cat <<'X'\nFilesystem Type 1024-blocks Used Available Capacity Mounted on\n"+strings.Join(lines, "\n")+"\nX")
	}
	root, added := "/dev/sda1 ext4 1000 190 810 19% /", "/dev/sdb1 ext4 1000 450 550 45% /any where"
	list(root)
	m, id := connected(t, ts)
	mounts := func() string {
		out := []string{}
		for _, d := range wantState(t, m, id, StateOnline).Disks {
			// The computer running the tests may have shares of its own.
			if !d.Network {
				out = append(out, d.Mount)
			}
		}
		return strings.Join(out, ",")
	}
	for _, step := range []struct {
		lines []string
		want  string
	}{{[]string{root}, "/"}, {[]string{root, added}, "/,/any where"}, {[]string{root}, "/"}} {
		list(step.lines...)
		m.ExpireReadings()
		if got := mounts(); got != step.want {
			t.Errorf("mounts = %q, want %q", got, step.want)
		}
	}
}

func TestNetworkDisks(t *testing.T) {
	ts := newTestServer(t)
	ts.stub(t, "df", `case "$*" in
*dead*) exec sleep 20 ;;
*stale*) echo "df: /mnt/stale: Stale file handle" >&2; exit 1 ;;
*nas*) echo "Filesystem Type 1024-blocks Used Available Capacity Mounted on"; echo "nas:/my share nfs4 1000 250 750 25% /mnt/it's nas" ;;
esac`)
	m, id := connected(t, ts)
	s, err := m.server(id)
	if err != nil {
		t.Fatal(err)
	}
	l := diskList{}
	for _, mount := range []string{`/mnt/dead`, `/mnt/it's\040nas`, `/mnt/stale`} {
		l.read("netmount", mount)
	}
	st := Status{Disks: l.sorted()}
	m.readNetworkDisks(t.Context(), s, &st)
	if d := st.Disks[0]; d.Problem != notResponding || d.Percent != -1 {
		t.Errorf("a dead share = %+v", d)
	}
	if d := st.Disks[1]; d.Problem != "" || d.Percent != 25 || !d.Network || d.Device != "nas:/my share" {
		t.Errorf("a share = %+v", d)
	}
	if d := st.Disks[2]; d.Problem != "Stale file handle" || !d.Network {
		t.Errorf("a stale share = %+v", d)
	}
}
