//go:build realstudio

package presets

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// Run by hand against the real Bambu Studio folder (read only):
//
//	BAMBU_STUDIO_DIR=~/.config/BambuStudio go test -tags realstudio -run Real ./internal/presets
func realLib(t *testing.T) *Library {
	t.Helper()
	dir := os.Getenv("BAMBU_STUDIO_DIR")
	if dir == "" {
		t.Skip("BAMBU_STUDIO_DIR not set")
	}
	l, err := Scan(dir, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

// Keys that exist in Studio's config but that no shipped system preset sets (the slicer default applies).
// Their name is checked by slicing in M5, not here.
var absentFromSystemPresets = map[string]bool{"brim_type": true}

func TestRealWhitelistKeysExistInSystemPresets(t *testing.T) {
	l := realLib(t)
	seen := map[string]bool{}
	for _, k := range []Kind{Process, Filament} {
		for _, p := range l.all(k) {
			if p.Origin != System {
				continue
			}
			f, err := l.Flatten(k, p.Name)
			if err != nil {
				t.Fatalf("%s %q: %v", k, p.Name, err)
			}
			for key := range f.Values {
				seen[key] = true
			}
		}
	}
	for _, key := range AllowedKeys() {
		if !seen[key] && !absentFromSystemPresets[key] {
			t.Errorf("whitelist key %q is set by no system preset: wrong name?", key)
		}
	}
}

func TestRealEveryPresetFlattens(t *testing.T) {
	l := realLib(t)
	n := 0
	for _, k := range Kinds {
		for _, p := range l.all(k) {
			if _, err := l.Flatten(k, p.Name); err != nil {
				t.Errorf("%s %q: %v", k, p.Name, err)
			}
			n++
		}
	}
	if n == 0 {
		t.Fatal("no preset found")
	}
	t.Logf("%d presets, vendor bundle %s, %d files skipped", n, l.Version, l.Skipped)
}

func TestRealMachineForModel(t *testing.T) {
	l := realLib(t)
	name, _ := MachineName("P1S", "0.4")
	items := l.List(Query{Kind: Machine, Model: "P1S", Nozzle: "0.4"})
	found := false
	for _, i := range items {
		if i.Name == name && i.Compatible {
			found = true
		}
	}
	if !found {
		t.Fatalf("%q not listed as compatible", name)
	}
}

func TestRealP1SMachineStartGcodeIsThePrinters(t *testing.T) {
	l := realLib(t)
	name, _ := MachineName("P1S", "0.4")
	f, err := l.Flatten(Machine, name)
	if err != nil {
		t.Fatal(err)
	}
	var s string
	if err := json.Unmarshal(f.Values["machine_start_gcode"], &s); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(s, ";===== machine: P1S") {
		t.Fatalf("machine_start_gcode starts with %.60q", s)
	}
}
