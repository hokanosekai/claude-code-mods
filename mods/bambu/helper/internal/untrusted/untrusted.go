// Package untrusted bounds and flattens the strings that come from files, presets or the slicer.
package untrusted

import (
	"strings"
	"unicode"
)

// Clean turns control, format, line and paragraph separator characters (bidi marks, zero-width
// characters, the tag block) and any whitespace run into one space, then cuts to max code points,
// the last one becoming an ellipsis. It never returns a newline.
func Clean(s string, max int) string {
	var b strings.Builder
	gap := false
	for _, r := range s {
		if unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) || unicode.IsSpace(r) {
			gap = true
			continue
		}
		if gap && b.Len() > 0 {
			b.WriteByte(' ')
		}
		gap = false
		b.WriteRune(r)
	}
	out := []rune(b.String())
	if max > 0 && len(out) > max {
		return string(out[:max-1]) + "…"
	}
	return string(out)
}
