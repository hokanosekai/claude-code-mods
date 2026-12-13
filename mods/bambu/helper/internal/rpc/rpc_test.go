package rpc

import (
	"bytes"
	"encoding/json"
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

func TestSecretInsideNumberKeepsLineValid(t *testing.T) {
	var b bytes.Buffer
	e := New(&b, redact.New("12345678"), "12345678")
	st := struct {
		N    int    `json:"n"`
		Name string `json:"name"`
	}{N: 12345678, Name: "code 12345678"}
	if err := e.State("main", st); err != nil {
		t.Fatal(err)
	}
	var got struct {
		State struct {
			N    json.Number `json:"n"`
			Name string      `json:"name"`
		} `json:"state"`
	}
	if err := json.Unmarshal(b.Bytes(), &got); err != nil {
		t.Fatalf("invalid line %q: %v", b.String(), err)
	}
	if got.State.N != "12345678" || got.State.Name != "code ***" {
		t.Fatalf("got %+v", got.State)
	}
}

func TestSecretWithQuoteInStringIsMasked(t *testing.T) {
	var b bytes.Buffer
	e := New(&b, redact.New(`pa"ss1`), `pa"ss1`)
	if err := e.Log("warn", `bad pa"ss1`); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(b.String(), "ss1") {
		t.Fatalf("leak: %s", b.String())
	}
}

func TestNilRedactIsIdentity(t *testing.T) {
	var b bytes.Buffer
	if err := New(&b, nil).Log("info", "hi"); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(b.String()) != `{"level":"info","msg":"hi","t":"log"}` {
		t.Fatalf("got %s", b.String())
	}
}
