package servers

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Account is a user or a group as the computer with the files knows it.
type Account struct {
	Name string `json:"name"`
	ID   string `json:"id"`
	// Problem says why there is no such account.
	Problem string `json:"problem"`
}

var accountPattern = regexp.MustCompile(`^[\pL\pN_][\pL\pN_.@\\+-]*\$?$`)

func isNumber(text string) bool {
	return text != "" && strings.Trim(text, "0123456789") == ""
}

// accountKey checks what was typed, and gives an ID one way of being written.
func accountKey(text string, group, numeric bool) (string, error) {
	kind, idName := "user", "UID"
	if group {
		kind, idName = "group", "GID"
	}
	if numeric {
		// The highest number means "leave it" to chown.
		id, err := strconv.ParseUint(text, 10, 32)
		if err != nil || id == 1<<32-1 || !isNumber(text) {
			return "", fmt.Errorf("%q is not a valid %s, which is a number from 0 to 4294967294", text, idName)
		}
		return strconv.FormatUint(id, 10), nil
	}
	if isNumber(text) {
		return "", fmt.Errorf("%s is a number, not a %s name; choose UID / GID to use it", text, kind)
	}
	if len(text) > 256 || !accountPattern.MatchString(text) {
		return "", fmt.Errorf("%q is not a valid %s name", text, kind)
	}
	return text, nil
}

// accountCommand prints the account's line of passwd or group, if there is one.
func accountCommand(key string, group, numeric bool) string {
	table, field := "passwd", "1"
	if group {
		table = "group"
	}
	if numeric {
		field = "3"
	}
	q := shellQuote(key)
	// getent takes a name of digits for an ID, so its answer is checked too.
	s := "K=" + q + "; export K; { getent " + table + " " + q + " 2>/dev/null; cat /etc/" + table + " 2>/dev/null; } | awk -F: '$" + field + ` == ENVIRON["K"] && !n++'` + "\n"
	if !group && !numeric {
		// macOS keeps people elsewhere.
		s += "id -u " + q + " >/dev/null 2>&1 && echo " + q + "::$(id -u " + q + ")\n"
	}
	return s
}

// ResolveAccount looks up a name, or an ID when numeric, where the files are.
func (m *Manager) ResolveAccount(ctx context.Context, id, text string, group, numeric bool) (Account, error) {
	key, err := accountKey(text, group, numeric)
	if err != nil {
		return Account{Problem: err.Error()}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, filesTimeout)
	defer cancel()
	res, err := m.shellAt(ctx, id, accountCommand(key, group, numeric), false, "")
	if err != nil {
		if isLost(err) {
			err = errConnectionLost
		}
		return Account{}, err
	}
	line, _, _ := strings.Cut(res.stdout, "\n")
	if f := strings.Split(line, ":"); len(f) >= 3 && isNumber(f[2]) {
		return Account{Name: f[0], ID: f[2]}, nil
	}
	kind := "user"
	if group {
		kind = "group"
	}
	what := "named " + key
	if numeric && group {
		what = "with GID " + key
	} else if numeric {
		what = "with UID " + key
	}
	where := "server"
	if id == "" {
		where = "computer"
	}
	return Account{Problem: fmt.Sprintf("there is no %s %s on this %s", kind, what, where)}, nil
}

// chownable is what chown and chgrp get for text: an account that exists.
func (m *Manager) chownable(ctx context.Context, id, text string, group, numeric bool) (string, error) {
	if text == "" {
		return "", nil
	}
	a, err := m.ResolveAccount(ctx, id, text, group, numeric)
	if err != nil {
		return "", err
	}
	if a.Problem != "" {
		return "", errors.New(a.Problem + "; nothing was changed")
	}
	// chown reads digits as a name first, so a name is safer where it has one.
	if isNumber(a.Name) || !accountPattern.MatchString(a.Name) {
		return a.ID, nil
	}
	return a.Name, nil
}
