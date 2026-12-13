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
