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
		`{"protocol":2,"t":"hello","version":"0.1.0"}`,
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

func TestMaskJSONKeepsNumbersAndMasksStringsAndKeys(t *testing.T) {
	secret := "12345678"
	raw := []byte(`{"id":12345678,"big":1234567812345678,"note":"code 12345678","k12345678":["x12345678"]}`)
	out, err := MaskJSON(raw, redact.New(secret), true, secret)
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	for _, want := range []string{`"id": 12345678`, `"big": 1234567812345678`, `"note": "code ***"`, `"k***"`, `"x***"`} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %s in %s", want, s)
		}
	}
	if strings.Contains(s, "code 12345678") || strings.Contains(s, "k12345678") {
		t.Fatalf("secret leaked: %s", s)
	}
	if _, err := MaskJSON([]byte(`{`), nil, true); err == nil {
		t.Fatal("invalid JSON must fail")
	}
}

func TestOversizedResultBecomesAnError(t *testing.T) {
	var b bytes.Buffer
	e := New(&b, nil)
	if err := e.Result("r1", map[string]string{"x": strings.Repeat("a", MaxReply+1)}); err != nil {
		t.Fatal(err)
	}
	line := b.String()
	if len(line) > 1<<10 || !strings.Contains(line, `"reply_too_large"`) || !strings.Contains(line, `"id":"r1"`) {
		t.Fatalf("%.200s", line)
	}
}
