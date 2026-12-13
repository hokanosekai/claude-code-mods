package main

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

func TestReplayStampsAndLoops(t *testing.T) {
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
	if len(lines) < 5 {
		t.Fatalf("expected a loop over 4 lines, got %d", len(lines))
	}
	var first struct{ State struct{ LastMessageAt int64 } }
	_ = json.Unmarshal([]byte(lines[0]), &first)
	if first.State.LastMessageAt != 1_000_000 {
		t.Fatalf("not stamped: %d", first.State.LastMessageAt)
	}
	var off struct{ State struct{ LastMessageAt int64 } }
	_ = json.Unmarshal([]byte(lines[3]), &off)
	if off.State.LastMessageAt != 1_000_000-180_000 {
		t.Fatalf("offline not 3 min ago: %d", off.State.LastMessageAt)
	}
}
