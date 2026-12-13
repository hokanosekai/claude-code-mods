package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

func TestReplayWarnsStampsAndLoops(t *testing.T) {
	var out bytes.Buffer
	e := rpc.New(&out, func(s string) string { return s })
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	now := time.UnixMilli(1_000_000)
	err := replay(ctx, e, "../../testdata/replay/demo.jsonl", 10*time.Millisecond, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) < 6 {
		t.Fatalf("expected a warning then a loop over 4 lines, got %d", len(lines))
	}
	var warn struct{ T, Level, Msg string }
	_ = json.Unmarshal([]byte(lines[0]), &warn)
	if warn.T != "log" || warn.Level != "warn" || warn.Msg != "replay mode: demo data, not a printer" {
		t.Fatalf("first line is not the replay warning: %s", lines[0])
	}
	var first struct{ State struct{ LastMessageAt int64 } }
	_ = json.Unmarshal([]byte(lines[1]), &first)
	if first.State.LastMessageAt != 1_000_000 {
		t.Fatalf("not stamped: %d", first.State.LastMessageAt)
	}
	var off struct{ State struct{ LastMessageAt int64 } }
	_ = json.Unmarshal([]byte(lines[4]), &off)
	if off.State.LastMessageAt != 1_000_000-180_000 {
		t.Fatalf("offline not 3 min ago: %d", off.State.LastMessageAt)
	}
}

func TestReplayFailsOnBadFile(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	cases := map[string]string{
		"missing":   filepath.Join(dir, "nope.jsonl"),
		"empty":     write("empty.jsonl", ""),
		"no events": write("junk.jsonl", "not json\n\n"),
		"too long":  write("long.jsonl", strings.Repeat("x", 2<<20)+"\n"),
	}
	for name, p := range cases {
		var out bytes.Buffer
		e := rpc.New(&out, nil)
		if err := replay(context.Background(), e, p, time.Millisecond, time.Now); err == nil {
			t.Errorf("%s: want an error", name)
		}
		if strings.Contains(out.String(), `"t":"state"`) {
			t.Errorf("%s: no state may be emitted", name)
		}
	}
}
