//go:build realslicer

package jobs

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/slicer"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
)

// Run by hand against the real Bambu Studio (read only on its folder, outputs in a temp dir):
//
//	BAMBU_STUDIO_DIR=~/.config/BambuStudio go test -tags realslicer -v -run Real ./internal/jobs
//
// Optional: BAMBU_SLICER_PATH, BAMBU_REAL_MACHINE, BAMBU_REAL_PROCESS, BAMBU_REAL_FILAMENT (names), BAMBU_REAL_ENUMS=1
// to slice once per enum value of the whitelist (slow: one slice each).
func realManager(t *testing.T) (*Manager, string) {
	t.Helper()
	dir := os.Getenv("BAMBU_STUDIO_DIR")
	if dir == "" {
		t.Skip("BAMBU_STUDIO_DIR not set")
	}
	home, _ := os.UserHomeDir()
	data := t.TempDir()
	return New(Config{
		DataDir: data, SlicerPath: os.Getenv("BAMBU_SLICER_PATH"), Probe: slicer.DefaultProbe(home), Parent: os.Environ(),
		Scan: func() (*presets.Library, error) { return presets.Scan(dir, presets.DefaultLimits) },
	}), data
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func realRequest(t *testing.T) Request {
	t.Helper()
	stl, err := filepath.Abs("../mesh/testdata/cube20.stl")
	if err != nil {
		t.Fatal(err)
	}
	return Request{
		Path:      stl,
		Machine:   envOr("BAMBU_REAL_MACHINE", "Bambu Lab P1S 0.4 nozzle"),
		Process:   envOr("BAMBU_REAL_PROCESS", "0.20mm Standard @BBL X1C"),
		Filaments: []string{envOr("BAMBU_REAL_FILAMENT", "Bambu PLA Basic @BBL P1S 0.4 nozzle")},
	}
}

func sliceReal(t *testing.T, m *Manager, r Request) Status {
	t.Helper()
	id, err := m.Start(r)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		st, _ := m.Status(id)
		if st.State != "running" {
			return st
		}
		time.Sleep(500 * time.Millisecond)
	}
	t.Fatal("slice did not finish in 5 minutes")
	return Status{}
}

func TestRealSliceCube(t *testing.T) {
	m, _ := realManager(t)
	st := sliceReal(t, m, realRequest(t))
	if st.State != "done" {
		t.Fatalf("%+v", st.Error)
	}
	p := st.Result.Plates[0]
	t.Logf("time %ds, grams %v, warnings %v", p.TimeSec, p.Grams, st.Result.Warnings)
	if p.TimeSec <= 0 || len(p.Grams) != 1 || p.Grams[0] <= 0 {
		t.Fatalf("a 20 mm cube must give a time and a weight: %+v", p)
	}
}

// The slicer echoes the effective settings in the project it exports: an override it did not understand would
// come back as another value. This confirms the enum spellings of the whitelist against the real CLI.
func TestRealEnumsAreAccepted(t *testing.T) {
	if os.Getenv("BAMBU_REAL_ENUMS") != "1" {
		t.Skip("BAMBU_REAL_ENUMS=1 to run (one slice per value)")
	}
	m, _ := realManager(t)
	for _, key := range []string{"sparse_infill_pattern", "support_type", "brim_type", "ironing_type"} {
		for _, v := range presets.EnumValues(key) {
			r := realRequest(t)
			r.Overrides = []presets.Override{{Key: key, Value: v, Reason: "enum check"}}
			st := sliceReal(t, m, r)
			if st.State != "done" {
				t.Errorf("%s=%q refused: %v", key, v, st.Error)
				continue
			}
			reg, _ := m.Slice(st.Result.SliceID)
			a, err := threemf.Open(reg.Path, threemf.DefaultLimits)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := a.Read("Metadata/project_settings.config", 8<<20)
			a.Close()
			if err != nil {
				t.Fatal(err)
			}
			var ps map[string]any
			if err := json.Unmarshal(raw, &ps); err != nil {
				t.Fatal(err)
			}
			if got, _ := ps[key].(string); got != v {
				t.Errorf("%s: asked %q, the slicer used %q", key, v, got)
			} else {
				t.Logf("%s=%q confirmed", key, v)
			}
		}
	}
}
