package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

// replay emits the state lines of file in a loop, one every interval, stamping lastMessageAt.
// Dev only: lets the mod's UI be checked without a printer (M0).
func replay(ctx context.Context, e *rpc.Emitter, file string, interval time.Duration, now func() time.Time) error {
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	var events []map[string]any
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var m map[string]any
		if json.Unmarshal(sc.Bytes(), &m) == nil {
			events = append(events, m)
		}
	}
	scanErr := sc.Err()
	f.Close()
	if scanErr != nil {
		return scanErr
	}
	if len(events) == 0 {
		return errors.New("replay file has no usable event")
	}
	if err := e.Log("warn", "replay mode: demo data, not a printer"); err != nil {
		return err
	}
	for i := 0; ; i++ {
		ev := events[i%len(events)]
		if st, ok := ev["state"].(map[string]any); ok {
			at := now().UnixMilli()
			if st["connection"] == "offline" {
				at -= 180_000
			}
			st["lastMessageAt"] = at
		}
		if err := e.Emit(ev); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(interval):
		}
	}
}
