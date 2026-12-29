package audit

import (
	"strings"
	"unicode"
)

// Environments a session can belong to.
const (
	EnvProduction   = "production"
	EnvStaging      = "staging"
	EnvDevelopment  = "development"
	EnvTesting      = "testing"
	EnvUnclassified = "unclassified"
)

var envWords = []struct {
	env   string
	words []string
}{
	// Production first: a server labelled both ways is treated as the riskier.
	{EnvProduction, []string{"prod", "production", "prd", "live"}},
	{EnvStaging, []string{"staging", "stage", "stg", "uat", "preprod"}},
	{EnvDevelopment, []string{"dev", "development", "develop"}},
	{EnvTesting, []string{"testing"}},
}

// Environment reads the environment from a server's labels: its group names,
// role and tags. A server with none of the known words is unclassified.
func Environment(labels ...string) string {
	words := map[string]bool{}
	for _, label := range labels {
		for _, w := range strings.FieldsFunc(strings.ToLower(label), func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		}) {
			words[w] = true
		}
	}
	for _, e := range envWords {
		for _, w := range e.words {
			if words[w] {
				return e.env
			}
		}
	}
	return EnvUnclassified
}
