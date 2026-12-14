package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

func TestSliceStartNeedsTheDataDirAndSlicer(t *testing.T) {
	m := call(t, opts(), "slice.start", `{"path":"/tmp/a.stl","machine":"Bambu Lab P1S 0.4 nozzle","process":"My Draft","filaments":["Test PLA Tuned"]}`)
	if code := m["error"].(map[string]any)["code"]; code != "no_data_dir" {
		t.Fatalf("%v", m)
	}
	if m := call(t, opts(), "slice.status", `{"jobId":"nope"}`); m["error"].(map[string]any)["code"] != "unknown_job" {
		t.Fatalf("%v", m)
	}
}

// One server, several requests: what a job does after slice.start returns is what the mod reads through slice.status.
func TestSliceStatusCarriesTheTypedErrorAsJSON(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell stand-in")
	}
	sh, _ := filepath.Abs("../../internal/slicer/testdata/fake-slicer.sh")
	o := opts()
	o.dataDir, o.slicerPath = t.TempDir(), sh
	src := filepath.Join(t.TempDir(), "m.stl")
	os.WriteFile(src, []byte("ok\n"), 0o600)

	var out lockedBuf
	s := rpc.NewServer(rpc.New(&out, redact.New("SECRET99")))
	defer registerAll(context.Background(), s, o, func(any) {})()
	ask := func(line string) map[string]any {
		t.Helper()
		out.mu.Lock()
		out.b.Reset()
		out.mu.Unlock()
		if err := s.Serve(context.Background(), strings.NewReader(line+"\n")); err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(bytes.TrimSpace(out.b.Bytes()), &m); err != nil {
			t.Fatalf("%v: %s", err, out.b.String())
		}
		return m
	}

	// An unknown process is only found when the job reads the presets: Start accepts, the job fails.
	m := ask(`{"id":"1","method":"slice.start","params":{"path":` + quote(src) + `,"machine":"Bambu Lab P1S 0.4 nozzle","process":"Nope","filaments":["Test PLA Tuned"]}}`)
	id, _ := m["result"].(map[string]any)["jobId"].(string)
	if id == "" {
		t.Fatalf("%v", m)
	}
	var st map[string]any
	for i := 0; i < 250; i++ {
		st = ask(`{"id":"2","method":"slice.status","params":{"jobId":"` + id + `"}}`)["result"].(map[string]any)
		if st["state"] != "running" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	e, _ := st["error"].(map[string]any)
	if st["state"] != "failed" || e["code"] != "unknown_preset" || e["message"] == nil || e["Code"] != nil {
		t.Fatalf("the wire shape of a failed job is {code, message}: %v", st)
	}
	if st["result"] != nil {
		t.Fatalf("%v", st)
	}
}
