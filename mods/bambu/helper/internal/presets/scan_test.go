package presets

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const studio = "testdata/studio"

func scan(t *testing.T) *Library {
	t.Helper()
	l, err := Scan(studio, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func val(t *testing.T, f *Flat, key string) string {
	t.Helper()
	raw, ok := f.Values[key]
	if !ok {
		t.Fatalf("%s has no key %s", f.Name, key)
	}
	var b bytes.Buffer
	if err := json.Compact(&b, raw); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestScanReadsSystemAndUserAndIgnoresInfoFiles(t *testing.T) {
	l := scan(t)
	if l.Version != "01.00.00.01" {
		t.Fatalf("version %q", l.Version)
	}
	p, ok := l.Get(Filament, "Test PLA @P1S - Copy")
	if !ok || p.Origin != User || p.Inherits != "Test PLA @P1S" {
		t.Fatalf("user preset: %+v %v", p, ok)
	}
	if _, ok := l.Get(Filament, "PFUSTESTFIXTURE"); ok {
		t.Fatal("a .info file must never become a preset")
	}
	if l.Skipped != 0 {
		t.Fatalf("skipped %d", l.Skipped)
	}
}

func TestScanRefusesMissingDirAndSkipsBadFiles(t *testing.T) {
	if _, err := Scan(filepath.Join(t.TempDir(), "nope"), DefaultLimits); err == nil {
		t.Fatal("a missing Studio dir must be an error")
	}
	d := t.TempDir()
	user := filepath.Join(d, "user", "1", "filament")
	if err := os.MkdirAll(user, 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(user, "bad.json"), []byte("{not json"), 0o644)
	os.WriteFile(filepath.Join(user, "big.json"), []byte(`{"name":"big","pad":"`+strings.Repeat("x", 200)+`"}`), 0o644)
	os.WriteFile(filepath.Join(user, "ok.json"), []byte(`{"name":"ok"}`), 0o644)
	os.Symlink(filepath.Join(user, "ok.json"), filepath.Join(user, "link.json"))
	l, err := Scan(d, Limits{MaxFile: 100, MaxFiles: 100})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := l.Get(Filament, "ok"); !ok {
		t.Fatal("ok preset missing")
	}
	if _, ok := l.Get(Filament, "big"); ok {
		t.Fatal("an oversized file must be skipped")
	}
	if l.Skipped < 2 {
		t.Fatalf("skipped %d", l.Skipped)
	}
}

func TestFlattenResolvesUserOverUserOverSystem(t *testing.T) {
	f, err := scan(t).Flatten(Filament, "Test PLA Tuned")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(f.Chain, []string{"Test PLA Tuned", "Test PLA @P1S - Copy", "Test PLA @P1S", "Test PLA @base", "fdm_filament_common"}) {
		t.Fatalf("chain %v", f.Chain)
	}
	// each key comes from the nearest preset that sets it
	for key, want := range map[string]string{
		"hot_plate_temp":      `["60"]`,        // the leaf
		"nozzle_temperature":  `["220","220"]`, // the user copy beats the system preset
		"filament_density":    `["1.24"]`,      // the root
		"filament_id":         `"GFTEST0"`,     // the @base template
		"compatible_printers": `["Bambu Lab P1S 0.4 nozzle"]`,
	} {
		got := val(t, f, key)
		if got != want {
			t.Errorf("%s = %s, want %s", key, got, want)
		}
	}
	if f.From["nozzle_temperature"] != "Test PLA @P1S - Copy" || f.From["hot_plate_temp"] != "Test PLA Tuned" || f.From["filament_density"] != "fdm_filament_common" {
		t.Fatalf("provenance %v", f.From)
	}
	if _, ok := f.Values["inherits"]; ok {
		t.Fatal("inherits must be gone")
	}
}

func TestFlattenErrors(t *testing.T) {
	l := scan(t)
	if _, err := l.Flatten(Process, "Loop A"); !errors.Is(err, ErrCycle) {
		t.Fatalf("cycle: %v", err)
	}
	if _, err := l.Flatten(Process, "Orphan"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("orphan: %v", err)
	}
	if _, err := l.Flatten(Process, "Nothing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
}

func TestSlicerJSONIsSystemFlavouredAndSelfContained(t *testing.T) {
	f, err := scan(t).Flatten(Process, "My Draft")
	if err != nil {
		t.Fatal(err)
	}
	b, err := f.SlicerJSON()
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	if m["name"] != "My Draft" || m["from"] != "system" || m["instantiation"] != "true" || m["layer_height"] != "0.3" || m["wall_loops"] != "3" {
		t.Fatalf("flat json: %v", m)
	}
	if _, ok := m["inherits"]; ok {
		t.Fatal("inherits must be gone")
	}
	if !reflect.DeepEqual(m["compatible_printers"], []any{"Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle"}) {
		t.Fatalf("compatible_printers lost: %v", m["compatible_printers"])
	}
}

func TestDisplayCutsLongValuesAndKeepsProvenance(t *testing.T) {
	f := &Flat{Values: map[string]json.RawMessage{"machine_start_gcode": json.RawMessage(`"` + strings.Repeat("G1 X0\\n", 100) + `"`), "wall_loops": json.RawMessage(`"3"`)},
		From: map[string]string{"wall_loops": "My Draft", "machine_start_gcode": "root"}}
	d := f.Display()
	if d[0].Key != "machine_start_gcode" || len([]rune(d[0].Value)) != maxValue || d[1].Value != "3" || d[1].From != "My Draft" {
		t.Fatalf("%+v", d)
	}
}
