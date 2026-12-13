// Package redact masks the access code and the serial in every output of the helper.
package redact

import (
	"encoding/json"
	"sort"
	"strings"
)

// minLen is the floor under which a secret is ignored: masking 1 to 3 characters would
// shred unrelated text (and numbers) for no real protection. Access codes and serials are longer.
const minLen = 4

// clean drops short and duplicate secrets and sorts the rest longest first, so a secret
// that contains another one is masked whole.
func clean(secrets []string) []string {
	seen := map[string]bool{}
	var list []string
	for _, s := range secrets {
		if len(s) >= minLen && !seen[s] {
			seen[s] = true
			list = append(list, s)
		}
	}
	sort.SliceStable(list, func(i, j int) bool { return len(list[i]) > len(list[j]) })
	return list
}

func replacer(list []string) func(string) string {
	return func(s string) string {
		for _, x := range list {
			s = strings.ReplaceAll(s, x, "***")
		}
		return s
	}
}

// New returns a function that replaces each secret of 4+ characters by ***.
func New(secrets ...string) func(string) string {
	return replacer(clean(secrets))
}

// Escaped returns a function for already marshaled JSON text: it masks the JSON-escaped
// form of each secret, and only when that form differs from the raw one (quote, backslash,
// control or non-ASCII character). A plain secret is left alone there, because in marshaled
// text it could sit inside a number.
func Escaped(secrets ...string) func(string) string {
	var list []string
	for _, s := range clean(secrets) {
		b, err := json.Marshal(s)
		if err != nil {
			continue
		}
		if e := string(b[1 : len(b)-1]); e != s {
			list = append(list, e)
		}
	}
	return replacer(list)
}
