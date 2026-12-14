package untrusted

import (
	"strings"
	"testing"
)

func TestClean(t *testing.T) {
	cases := []struct {
		name, in string
		max      int
		want     string
	}{
		{"plain", "benchy", 120, "benchy"},
		{"newlines and tabs collapse", "a\n\n b\t\tc", 120, "a b c"},
		{"bidi override and zero width", "ab\u202ecd\u200bef", 120, "ab cd ef"},
		{"tag block", "x\U000e0041\U000e0042y", 120, "x y"},
		{"line separator", "a\u2028b\u2029c", 120, "a b c"},
		{"c1 control", "a\u0085b", 120, "a b"},
		{"cut by code point", strings.Repeat("é", 10), 5, "éééé…"},
		{"emoji not split", strings.Repeat("😀", 10), 4, "😀😀😀…"},
		{"empty", "", 10, ""},
		{"invalid utf8 survives", "a\xffb", 10, "a�b"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Clean(c.in, c.max); got != c.want {
				t.Fatalf("got %q want %q", got, c.want)
			}
		})
	}
}
