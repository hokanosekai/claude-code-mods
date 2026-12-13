// Package redact masks the access code and the serial in every output of the helper.
package redact

import "strings"

// New returns a function that replaces each secret of 4+ characters by ***.
func New(secrets ...string) func(string) string {
	var list []string
	for _, s := range secrets {
		if len(s) >= 4 {
			list = append(list, s)
		}
	}
	return func(s string) string {
		for _, x := range list {
			s = strings.ReplaceAll(s, x, "***")
		}
		return s
	}
}
