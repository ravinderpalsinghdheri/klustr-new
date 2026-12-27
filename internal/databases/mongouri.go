package databases

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

const (
	mongoScheme    = "mongodb://"
	mongoSRVScheme = "mongodb+srv://"
	maxURILen      = 4096
)

// mongoURI is a MongoDB connection string taken apart. Errors about one never
// quote it: it can hold a password.
type mongoURI struct {
	SRV            bool
	Hosts          []string
	User, Password string
	Database       string
	// Options are kept as they were written.
	Options []string
}

func parseMongoURI(text string) (mongoURI, error) {
	var u mongoURI
	rest, ok := strings.CutPrefix(text, mongoSRVScheme)
	if ok {
		u.SRV = true
	} else if rest, ok = strings.CutPrefix(text, mongoScheme); !ok {
		return u, errors.New("a MongoDB connection URI starts with mongodb:// or mongodb+srv://")
	}
	if len(text) > maxURILen {
		return u, errors.New("the connection URI is too long")
	}
	rest, options, _ := strings.Cut(rest, "?")
	// The last one, as people forget to encode an @ in a password.
	if at := strings.LastIndex(rest, "@"); at >= 0 {
		user, password, _ := strings.Cut(rest[:at], ":")
		u.User, u.Password = unescaped(user), unescaped(password)
		// Atlas hands its URI out like this.
		if strings.HasPrefix(u.Password, "<") && strings.HasSuffix(u.Password, ">") {
			u.Password = ""
		}
		rest = rest[at+1:]
	}
	hosts, database, _ := strings.Cut(rest, "/")
	u.Database = unescaped(database)
	for _, host := range strings.Split(hosts, ",") {
		if host == "" || strings.ContainsAny(host, " \t@/<>") {
			return u, errors.New("the connection URI holds no valid host name")
		}
		if u.SRV {
			if strings.Contains(host, ":") {
				return u, errors.New("a mongodb+srv URI takes no port: DNS tells the ports")
			}
		} else if err := checkMongoHost(host); err != nil {
			return u, err
		}
		u.Hosts = append(u.Hosts, host)
	}
	if u.SRV && len(u.Hosts) != 1 {
		return u, errors.New("a mongodb+srv URI takes exactly one host name")
	}
	for _, option := range strings.FieldsFunc(options, func(r rune) bool { return r == '&' || r == ';' }) {
		name, value, ok := strings.Cut(option, "=")
		if !ok || name == "" {
			return u, errors.New("every option of the connection URI must be name=value")
		}
		if slices.ContainsFunc([]string{"tlsCertificateKeyFilePassword", "sslClientCertificateKeyPassword", "proxyPassword"}, func(s string) bool { return strings.EqualFold(s, name) }) ||
			strings.Contains(strings.ToUpper(unescaped(value)), "AWS_SESSION_TOKEN") {
			return u, fmt.Errorf("the option %s holds a secret, which would be saved unprotected", name)
		}
		u.Options = append(u.Options, option)
	}
	return u, nil
}

func checkMongoHost(host string) error {
	name, port := host, ""
	if i := strings.LastIndex(host, ":"); i > strings.LastIndex(host, "]") {
		name, port = host[:i], host[i+1:]
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return errors.New("the connection URI holds a port that is not between 1 and 65535")
		}
	}
	if name == "" || strings.Contains(name, ":") && !strings.HasPrefix(name, "[") {
		return errors.New("the connection URI holds no valid host name")
	}
	return nil
}

func unescaped(s string) string {
	if out, err := url.PathUnescape(s); err == nil {
		return out
	}
	return s
}

// escaped writes a space as %20: here a + stands for itself.
func escaped(s string) string { return strings.ReplaceAll(url.QueryEscape(s), "+", "%20") }

func (u mongoURI) option(name string) (string, bool) {
	for _, o := range u.Options {
		if k, v, _ := strings.Cut(o, "="); strings.EqualFold(k, name) {
			return unescaped(v), true
		}
	}
	return "", false
}

func (u mongoURI) scheme() string {
	if u.SRV {
		return mongoSRVScheme
	}
	return mongoScheme
}

// write puts the URI together, with an account only when user is not empty.
func (u mongoURI) write(user, password string) string {
	b := u.scheme()
	if user != "" {
		b += escaped(user)
		if password != "" {
			b += ":" + escaped(password)
		}
		b += "@"
	}
	b += strings.Join(u.Hosts, ",")
	if u.Database != "" || len(u.Options) > 0 {
		b += "/" + url.PathEscape(u.Database)
	}
	if len(u.Options) > 0 {
		b += "?" + strings.Join(u.Options, "&")
	}
	return b
}

func (u mongoURI) with(option string) mongoURI {
	name, _, _ := strings.Cut(option, "=")
	u.Options = append(slices.DeleteFunc(slices.Clone(u.Options), func(o string) bool {
		k, _, _ := strings.Cut(o, "=")
		return strings.EqualFold(k, name)
	}), option)
	return u
}

func (u mongoURI) tls() bool {
	for _, name := range []string{"tls", "ssl"} {
		if v, ok := u.option(name); ok {
			return v == "true"
		}
	}
	return u.SRV
}

// direct is a URI that names one server and no set, which then is meant
// itself, as in mongosh.
func (u mongoURI) direct() bool {
	if v, ok := u.option("directConnection"); ok {
		return v == "true"
	}
	_, set := u.option("replicaSet")
	balanced, _ := u.option("loadBalanced")
	return !u.SRV && !set && balanced != "true" && len(u.Hosts) == 1
}

func (u mongoURI) atlas() bool {
	return strings.HasSuffix(strings.ToLower(hostOf(u.Hosts[0])), ".mongodb.net")
}

// address is the first host and its port, which is 0 when DNS tells it.
func (u mongoURI) address() (host string, port int) {
	if u.SRV {
		return u.Hosts[0], 0
	}
	if h, p, err := net.SplitHostPort(u.Hosts[0]); err == nil {
		port, _ = strconv.Atoi(p)
		return h, port
	}
	return strings.Trim(u.Hosts[0], "[]"), defaultPorts[MongoDB]
}

// takeAccount moves the account out of the URI: the password must reach neither
// the saved list nor the frontend again.
func takeAccount(in Instance, secret *string) (Instance, *string) {
	in.URI = strings.TrimSpace(in.URI)
	if in.URI == "" {
		return in, secret
	}
	u, err := parseMongoURI(in.URI)
	if err != nil {
		return in, secret
	}
	if u.User != "" {
		in.User = u.User
	}
	if u.Password != "" && (secret == nil || *secret == "") {
		secret = &u.Password
	}
	in.URI = u.write("", "")
	return in, secret
}

// normalizeURI also fills Host and Port, by which a database is shown and found.
func normalizeURI(in Instance) (Instance, error) {
	in.URI = strings.TrimSpace(in.URI)
	if in.Engine != MongoDB {
		in.URI, in.TimeoutSeconds = "", 0
	}
	if in.TimeoutSeconds < 0 || in.TimeoutSeconds > maxTimeout {
		return in, fmt.Errorf("the connection timeout must be between 1 and %d seconds", maxTimeout)
	}
	if in.Route == RouteKubernetes {
		in.URI = ""
	}
	if in.URI == "" {
		return in, nil
	}
	u, err := parseMongoURI(in.URI)
	if err != nil {
		return in, err
	}
	in.URI = u.write("", "")
	in.Host, in.Port = u.address()
	return in, nil
}

// whole says that in stands for all servers behind its URI, not for one.
func (in Instance) whole() bool {
	if in.URI == "" {
		return false
	}
	u, err := parseMongoURI(in.URI)
	return err == nil && !u.direct()
}
