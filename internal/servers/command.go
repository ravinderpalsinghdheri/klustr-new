package servers

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"
	"unicode/utf16"
)

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// posixCommand wraps a script so any login shell passes it on untouched: the
// text between the quotes holds nothing that sh, bash, zsh, fish or csh treat
// differently.
func posixCommand(script string) string {
	return `sh -c 'eval "$(echo ` + base64.StdEncoding.EncodeToString([]byte(script)) + ` | base64 -d)"'`
}

// needsSudoMark is printed when root is needed and sudo wants a password that
// Klustr does not have.
const needsSudoMark = "klustr:sudo-needs-password"

var errNeedsSudo = errors.New("this needs administrator rights, and sudo asks for a password on this server. Open an SSH session to do it there, or allow this user to use sudo without a password")

// elevatedScript runs script as root: directly for root, through sudo when it
// asks for nothing, else with the password the caller sends on stdin.
func elevatedScript(script string, havePassword bool) string {
	withPassword := "echo " + needsSudoMark + " >&2; exit 1"
	if havePassword {
		withPassword = `sudo -S -p '' sh -c "$S"`
	}
	return `S="$(echo ` + base64.StdEncoding.EncodeToString([]byte("exec </dev/null\n"+script)) + ` | base64 -d)"
if [ "$(id -u)" = 0 ]; then sh -c "$S"
elif sudo -n true 2>/dev/null; then sudo -n sh -c "$S"
else ` + withPassword + `
fi`
}

// powershellBootstrap reads the script from stdin. Passing it as an argument
// would cap it at the 8191 characters cmd.exe allows.
const powershellBootstrap = `$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$s=$input | Out-String
$global:LASTEXITCODE=0
try { & ([scriptblock]::Create($s)) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
exit $global:LASTEXITCODE`

func powershellCommand() string {
	units := utf16.Encode([]rune(powershellBootstrap))
	raw := make([]byte, 0, len(units)*2)
	for _, u := range units {
		raw = binary.LittleEndian.AppendUint16(raw, u)
	}
	return "powershell -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand " + base64.StdEncoding.EncodeToString(raw)
}

func unsupported(platform string) error {
	return fmt.Errorf("not available on %s; Linux and Windows servers are supported", platform)
}

// scripts is one action, written for each platform.
type scripts struct {
	linux   string
	windows string
}

func (sc scripts) build(platform string) (string, string, error) {
	switch {
	case platform == platformLinux && sc.linux != "":
		return posixCommand(sc.linux), "", nil
	case platform == platformWindows && sc.windows != "":
		return powershellCommand(), sc.windows, nil
	}
	return "", "", unsupported(platform)
}

// elevated is build with root on Linux. A Windows SSH session of an
// administrator is elevated already.
func (sc scripts) elevated(s Server, secret string) func(string) (string, string, error) {
	return func(platform string) (string, string, error) {
		if platform != platformLinux || sc.linux == "" {
			return sc.build(platform)
		}
		// The secret of a key is its passphrase, which sudo has no use for.
		if s.Auth != AuthPassword || secret == "" {
			return posixCommand(elevatedScript(sc.linux, false)), "", nil
		}
		return posixCommand(elevatedScript(sc.linux, true)), secret + "\n", nil
	}
}
