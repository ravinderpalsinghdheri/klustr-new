package servers

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
)

const (
	SudoReady    = "ready"
	SudoPassword = "password"
	SudoMissing  = "missing"
	SudoDenied   = "denied"
)

// SudoAccess says whether the signed-in user can run commands as root.
type SudoAccess struct {
	State   string `json:"state"`
	Problem string `json:"problem"`
}

const (
	// elevatedMark comes first once a script runs as root. What fails before
	// it is sudo's doing, and what fails after it the script's.
	elevatedMark = "klustr:elevated"
	noSudoMark   = "klustr:no-sudo"
)

var (
	errSudoMissing  = errors.New("sudo is not installed on this server; nothing was changed")
	errSudoPassword = errors.New("sudo asks for a password on this server; nothing was changed")
	errSudoWrong    = errors.New("sudo did not accept this password; nothing was changed")
	errSudoDenied   = errors.New("this user is not allowed to use sudo on this server; nothing was changed")
)

// sudoScript runs script as root, or not at all. The password comes on stdin,
// and -k has sudo forget it again.
func sudoScript(script string, havePassword bool) string {
	ask := "echo " + needsSudoMark + " >&2; exit 1"
	if havePassword {
		ask = `sudo -k -S -p '' sh -c "$S"`
	}
	inner := "exec </dev/null\necho " + elevatedMark + " >&2\n" + script
	return `export LC_ALL=C
S="$(echo ` + base64.StdEncoding.EncodeToString([]byte(inner)) + ` | base64 -d)"
if [ "$(id -u)" = 0 ]; then sh -c "$S"
elif ! command -v sudo >/dev/null 2>&1; then echo ` + noSudoMark + ` >&2; exit 1
elif sudo -n true 2>/dev/null; then sudo -n sh -c "$S"
else ` + ask + `
fi`
}

// sudoResult tells a refusal by sudo from what the script itself reports.
func sudoResult(res result) (result, error) {
	if _, after, ok := strings.Cut(res.stderr, elevatedMark+"\n"); ok {
		res.stderr = after
		return res, nil
	}
	said := func(any ...string) bool {
		for _, s := range any {
			if strings.Contains(res.stderr, s) {
				return true
			}
		}
		return false
	}
	switch {
	case said(noSudoMark):
		return result{}, errSudoMissing
	case said(needsSudoMark):
		return result{}, errSudoPassword
	// The second wording of each is that of sudo-rs.
	case said("not in the sudoers", "not allowed to", "may not run sudo", "afraid I can't"):
		return result{}, errSudoDenied
	case said("ncorrect password", "ry again", "ncorrect authentication", "uthentication failed", "no password was provided"):
		return result{}, errSudoWrong
	}
	lines := strings.Split(strings.TrimSpace(strings.ToValidUTF8(res.stderr, "\uFFFD")), "\n")
	return result{}, errors.New("sudo refused, and nothing was changed: " + lines[len(lines)-1])
}

// CheckSudo asks before anything is changed. A sign-in password that Klustr
// already holds is tried once.
func (m *Manager) CheckSudo(ctx context.Context, id string) (SudoAccess, error) {
	if id == "" {
		return SudoAccess{}, errors.New("this computer asks for the password itself")
	}
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	_, err := m.shellAt(ctx, id, "true", true, "")
	switch {
	case err == nil:
		return SudoAccess{State: SudoReady}, nil
	case errors.Is(err, errSudoPassword), errors.Is(err, errSudoWrong):
		return SudoAccess{State: SudoPassword}, nil
	case errors.Is(err, errSudoMissing):
		return SudoAccess{State: SudoMissing, Problem: "sudo is not installed on this server"}, nil
	case errors.Is(err, errSudoDenied):
		return SudoAccess{State: SudoDenied, Problem: "this user is not allowed to use sudo on this server"}, nil
	}
	return SudoAccess{}, err
}
