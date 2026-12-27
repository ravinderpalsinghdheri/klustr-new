//go:build !windows && !darwin

package apps

func discover() List { return xdgFromEnv().discover() }
