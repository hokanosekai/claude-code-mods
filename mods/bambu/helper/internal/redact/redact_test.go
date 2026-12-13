package redact

import "testing"

func TestMasksEverySecret(t *testing.T) {
	f := New("12345678", "01P00A123456", "", "ab")
	got := f(`{"sn":"01P00A123456","code":"12345678","x":"ab"}`)
	want := `{"sn":"***","code":"***","x":"ab"}`
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestLongestFirstAndDedupe(t *testing.T) {
	f := New("abcd", "abcdef", "abcd", "abcdef")
	if got := f("x abcdef y abcd z"); got != "x *** y *** z" {
		t.Fatalf("got %s", got)
	}
}

func TestShortSecretsAreIgnored(t *testing.T) {
	if got := New("abc")("abc"); got != "abc" {
		t.Fatalf("3-char secret masked: %s", got)
	}
}

func TestEscapedMasksOnlyEscapedForms(t *testing.T) {
	f := Escaped(`a"bcd`, "plain99")
	if got := f(`{"x":"a\"bcd","n":99999,"p":"plain99"}`); got != `{"x":"***","n":99999,"p":"plain99"}` {
		t.Fatalf("got %s", got)
	}
}
