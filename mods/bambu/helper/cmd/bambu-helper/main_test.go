package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWritePrivateIsMode0600EvenOverAnExistingFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "report.json")
	if err := os.WriteFile(p, []byte("old old old old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writePrivate(p, []byte("new")); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode().Perm())
	}
	if b, _ := os.ReadFile(p); string(b) != "new" {
		t.Fatalf("content %q", b)
	}
}

func TestMaskReportKeepsNumbersMasksStrings(t *testing.T) {
	cfg := config{serial: "01P00A123456", code: "12345678"}
	out, err := maskReport([]byte(`{"print":{"sequence_id":12345678,"ip":"x12345678","sn":"01P00A123456"}}`), cfg)
	if err != nil {
		t.Fatal(err)
	}
	want := "{\n  \"print\": {\n    \"ip\": \"x***\",\n    \"sequence_id\": 12345678,\n    \"sn\": \"***\"\n  }\n}\n"
	if string(out) != want {
		t.Fatalf("got %q", out)
	}
}
