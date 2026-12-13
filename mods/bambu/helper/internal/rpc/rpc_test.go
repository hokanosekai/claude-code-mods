package rpc

import (
	"bytes"
	"strings"
	"testing"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
)

func TestEmitsRedactedJSONLines(t *testing.T) {
	var b bytes.Buffer
	e := New(&b, redact.New("SECRET99"))
	if err := e.Hello("0.1.0"); err != nil {
		t.Fatal(err)
	}
	if err := e.Log("warn", "bad SECRET99"); err != nil {
		t.Fatal(err)
	}
	if err := e.State("main", map[string]any{"id": "main"}); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(b.String()), "\n")
	want := []string{
		`{"protocol":1,"t":"hello","version":"0.1.0"}`,
		`{"level":"warn","msg":"bad ***","t":"log"}`,
		`{"id":"main","state":{"id":"main"},"t":"state"}`,
	}
	for i := range want {
		if lines[i] != want[i] {
			t.Fatalf("line %d: got %s want %s", i, lines[i], want[i])
		}
	}
}
