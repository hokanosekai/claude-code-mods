//go:build realstudio

package presets

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// Keys that name or date a preset instead of configuring the slicer: Studio rewrites them on export.
func isMeta(k string) bool {
	switch k {
	case "name", "from", "inherits", "instantiation", "version", "setting_id", "filament_id", "compatible_printers", "compatible_prints":
		return true
	}
	return strings.HasSuffix(k, "_settings_id")
}

// scalar reads a value as Studio spells it back: "100%" and "100" are the same number, "1.0" and "1" too.
func scalar(v any) string {
	s, ok := v.(string)
	if !ok {
		b, _ := json.Marshal(v)
		return string(b)
	}
	t := strings.TrimSuffix(s, "%")
	if f, err := strconv.ParseFloat(t, 64); err == nil {
		return strconv.FormatFloat(f, 'g', -1, 64)
	}
	return s
}

// same compares what Studio wrote in the project (got) with the effective value of the preset (want).
// Per-extruder-variant arrays: Studio keeps the entries of the variants the printer uses, so a project array
// that is a prefix of the preset's one counts as equal.
func same(got, want any) bool {
	g, gok := got.([]any)
	w, wok := want.([]any)
	if gok && wok {
		if len(g) > len(w) {
			return false
		}
		for i := range g {
			if scalar(g[i]) != scalar(w[i]) {
				return false
			}
		}
		return true
	}
	return scalar(got) == scalar(want)
}

// Compares the effective values this helper computes with the ones Bambu Studio wrote in a project it exported:
// the M3 criterion. In Studio: slice with the presets under test, "Export plate sliced file" to a .3mf, then
//
//	BAMBU_STUDIO_DIR=~/.config/BambuStudio BAMBU_COMPARE_3MF=/path/export.3mf \
//	BAMBU_COMPARE_MACHINE='...' BAMBU_COMPARE_PROCESS='...' BAMBU_COMPARE_FILAMENT='...' \
//	go test -tags realstudio -run RealFlattenMatches -v ./internal/presets
//
// Only key names are printed, never values. The test fails when a key of the override whitelist differs; any
// other difference is logged for a human to read (a newer Studio can change a default the vendor bundle lacks).
// BAMBU_COMPARE_SLOT (default 0) is the filament slot of the project the filament preset was used in.
func TestRealFlattenMatchesStudioExport(t *testing.T) {
	path := os.Getenv("BAMBU_COMPARE_3MF")
	if path == "" {
		t.Skip("BAMBU_COMPARE_3MF not set")
	}
	l := realLib(t)
	raw, err := readProjectSettings(path)
	if err != nil {
		t.Fatal(err)
	}
	var project map[string]any
	if err := json.Unmarshal(raw, &project); err != nil {
		t.Fatal(err)
	}
	slot := 0
	if s := os.Getenv("BAMBU_COMPARE_SLOT"); s != "" {
		if slot, err = strconv.Atoi(s); err != nil || slot < 0 {
			t.Fatalf("BAMBU_COMPARE_SLOT: %q", s)
		}
	}
	allowed := map[string]bool{}
	for _, k := range AllowedKeys() {
		allowed[k] = true
	}
	for _, c := range []struct {
		kind Kind
		env  string
	}{{Machine, "BAMBU_COMPARE_MACHINE"}, {Process, "BAMBU_COMPARE_PROCESS"}, {Filament, "BAMBU_COMPARE_FILAMENT"}} {
		name := os.Getenv(c.env)
		if name == "" {
			continue
		}
		f, err := l.Flatten(c.kind, name)
		if err != nil {
			t.Fatalf("%s: %v", c.kind, err)
		}
		var same_, absent int
		var diff []string
		for key, rawWant := range f.Values {
			if isMeta(key) {
				continue
			}
			got, ok := project[key]
			if !ok {
				absent++
				continue
			}
			var want any
			if err := json.Unmarshal(rawWant, &want); err != nil {
				t.Fatal(err)
			}
			if c.kind == Filament {
				// a filament value sits at its slot in the project's per-filament array
				if arr, ok := got.([]any); ok && len(arr) > slot {
					got = arr[slot]
					if w, ok := want.([]any); ok && len(w) > 0 {
						want = w[0]
					}
				}
			}
			if same(got, want) {
				same_++
			} else {
				diff = append(diff, key)
			}
		}
		sort.Strings(diff)
		t.Logf("%s: %d same, %d differ, %d not in the project file", c.kind, same_, len(diff), absent)
		for _, k := range diff {
			if allowed[k] {
				t.Errorf("%s: whitelist key %q differs from Studio's export", c.kind, k)
			}
		}
		if len(diff) > 0 {
			t.Logf("%s: keys that differ (to read by hand): %v", c.kind, diff)
		}
	}
}

// readProjectSettings reads Metadata/project_settings.config out of an exported 3MF (a zip), capped at 8 MiB.
// The threemf package arrives in a later task: this test only needs that one entry.
func readProjectSettings(path string) ([]byte, error) {
	z, err := zip.OpenReader(path)
	if err != nil {
		return nil, err
	}
	defer z.Close()
	for _, f := range z.File {
		if f.Name != "Metadata/project_settings.config" {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer r.Close()
		b, err := io.ReadAll(io.LimitReader(r, 8<<20+1))
		if err != nil {
			return nil, err
		}
		if len(b) > 8<<20 {
			return nil, fmt.Errorf("project_settings.config is larger than 8 MiB")
		}
		return b, nil
	}
	return nil, fmt.Errorf("no Metadata/project_settings.config in the archive")
}
