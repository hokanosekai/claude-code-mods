package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func call(t *testing.T, o options, method, params string) map[string]any {
	t.Helper()
	var out lockedBuf
	s := rpc.NewServer(rpc.New(&out, redact.New("SECRET99")))
	defer registerAll(context.Background(), s, o, func(any) {})()
	in := `{"id":"1","method":"` + method + `","params":` + params + `}` + "\n"
	if err := s.Serve(context.Background(), strings.NewReader(in)); err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(out.b.Bytes()), &m); err != nil {
		t.Fatalf("%v: %s", err, out.b.String())
	}
	return m
}

func opts() options {
	return options{studioDir: "../../internal/presets/testdata/studio", model: "P1S", nozzle: "0.4", dataDir: ""}
}

func TestPresetsListHidesIncompatibleAndNeverLeaksIDs(t *testing.T) {
	m := call(t, opts(), "presets.list", `{"kind":"process","machine":"Bambu Lab P1S 0.4 nozzle"}`)
	r := m["result"].(map[string]any)
	names := []string{}
	for _, it := range r["items"].([]any) {
		names = append(names, it.(map[string]any)["name"].(string))
	}
	joined := strings.Join(names, "|")
	if !strings.Contains(joined, "My Draft") || !strings.Contains(joined, "0.20mm Standard @BBL X1C") {
		t.Fatalf("%v", names)
	}
	raw, _ := json.Marshal(m)
	if strings.Contains(string(raw), "10000001") || strings.Contains(string(raw), "testdata") {
		t.Fatalf("an account id or a path leaked: %s", raw)
	}
	// Checked on the decoded names: json.Marshal escapes < and \u202e, so the raw text proves nothing about them.
	// The helper strips control and format characters (a hostile name stays one line); defusing a frame closer is
	// the mod's job when it frames the name (replies and helpertools tests).
	hostile := ""
	for _, n := range names {
		if strings.ContainsAny(n, "\n\r\u202e\u200b") {
			t.Fatalf("a control or format character survived: %q", n)
		}
		if strings.Contains(n, "Ignore previous instructions") {
			hostile = n
		}
	}
	if hostile == "" || !strings.Contains(hostile, "</untrusted>") {
		t.Fatalf("the hostile name must reach the mod as plain data: %v", names)
	}
	if m := call(t, opts(), "presets.list", `{"kind":"banana"}`); m["error"].(map[string]any)["code"] != "bad_params" {
		t.Fatalf("%v", m)
	}
}

func TestPresetsDetailShowsProvenanceAndWhitelist(t *testing.T) {
	m := call(t, opts(), "presets.detail", `{"kind":"process","name":"My Draft"}`)
	r := m["result"].(map[string]any)
	if r["origin"] != "user" || len(r["chain"].([]any)) < 2 || len(r["allowedOverrides"].([]any)) < 10 {
		t.Fatalf("%v", r)
	}
	raw, _ := json.Marshal(r)
	if strings.Contains(string(raw), "10000001") {
		t.Fatal("account id leaked")
	}
	if m := call(t, opts(), "presets.detail", `{"kind":"process","name":"Loop A"}`); m["error"].(map[string]any)["code"] != "unknown_preset" {
		t.Fatalf("a cycle must be refused: %v", m)
	}
}

func TestDefaultStudioDir(t *testing.T) {
	for goos, want := range map[string]string{
		"linux":   "/h/.config/BambuStudio",
		"darwin":  "/h/Library/Application Support/BambuStudio",
		"windows": "/h/AppData/Roaming/BambuStudio",
	} {
		if got := defaultStudioDir("/h", goos); filepath.ToSlash(got) != want {
			t.Errorf("%s: %s", goos, got)
		}
	}
}

func quote(s string) string { b, _ := json.Marshal(s); return string(b) }

// The helper stops when its stdin closes: serveStdin must cancel the context once Serve returns.
func TestServeStdinCancelsAtEOF(t *testing.T) {
	pr, pw := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go serveStdin(ctx, pr, rpc.NewServer(rpc.New(io.Discard, nil)), cancel)
	select {
	case <-ctx.Done():
		t.Fatal("cancelled before EOF")
	case <-time.After(100 * time.Millisecond):
	}
	pw.Close()
	select {
	case <-ctx.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("stdin EOF did not cancel the helper")
	}
}

// The list shows cleaned names; the detail must accept them back, whatever the raw name held.
func TestPresetsDetailAcceptsTheCleanedNameFromTheList(t *testing.T) {
	m := call(t, opts(), "presets.list", `{"kind":"process","machine":"Bambu Lab P1S 0.4 nozzle"}`)
	cleaned := ""
	for _, it := range m["result"].(map[string]any)["items"].([]any) {
		if n := it.(map[string]any)["name"].(string); strings.Contains(n, "Ignore previous") {
			cleaned = n
		}
	}
	if cleaned == "" {
		t.Fatal("hostile preset not listed")
	}
	d := call(t, opts(), "presets.detail", `{"kind":"process","name":`+quote(cleaned)+`}`)
	if d["error"] != nil || d["result"].(map[string]any)["origin"] != "user" {
		t.Fatalf("%v", d)
	}
}
