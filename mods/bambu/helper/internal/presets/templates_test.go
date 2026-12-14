package presets

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// studio28 builds a tree like Bambu Studio 2.x: the presets do not carry the machine G-codes, separate
// `<preset> template <key>.json` files do.
func studio28(t *testing.T, mod func(dir string)) *Library {
	t.Helper()
	d := t.TempDir()
	m := filepath.Join(d, "system", "BBL", "machine")
	if err := os.MkdirAll(m, 0o755); err != nil {
		t.Fatal(err)
	}
	w := func(file, body string) {
		if err := os.WriteFile(filepath.Join(m, file), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	tpl := func(preset, key, value string) {
		n := preset + " template " + key
		b, _ := json.Marshal(map[string]string{"name": n, "instantiation": "false", key: value})
		w(n+".json", string(b))
	}
	w("fdm_machine_common.json", `{"name":"fdm_machine_common","instantiation":"false","machine_start_gcode":"GENERIC","change_filament_gcode":"GENERIC","machine_end_gcode":"GENERIC"}`)
	w("fdm_bbl_3dp_001_common.json", `{"name":"fdm_bbl_3dp_001_common","inherits":"fdm_machine_common","instantiation":"false","machine_end_gcode":"OWN END"}`)
	w("Bambu Lab P1S 0.4 nozzle.json", `{"name":"Bambu Lab P1S 0.4 nozzle","inherits":"fdm_bbl_3dp_001_common","instantiation":"true","printer_model":"Bambu Lab P1S"}`)
	w("Bambu Lab P1S 0.2 nozzle.json", `{"name":"Bambu Lab P1S 0.2 nozzle","inherits":"Bambu Lab P1S 0.4 nozzle","instantiation":"true"}`)
	tpl("fdm_bbl_3dp_001_common", "machine_end_gcode", "TEMPLATE END (loses to own key)")
	tpl("fdm_bbl_3dp_001_common", "layer_change_gcode", "COMMON LAYER")
	tpl("Bambu Lab P1S 0.4 nozzle", "machine_start_gcode", "P1S 0.4 START")
	tpl("Bambu Lab P1S 0.4 nozzle", "change_filament_gcode", "P1S 0.4 CHANGE")
	tpl("Bambu Lab P1S 0.2 nozzle", "machine_start_gcode", "P1S 0.2 START")
	if mod != nil {
		mod(m)
	}
	l, err := Scan(d, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestFlattenMergesMachineTemplates(t *testing.T) {
	l := studio28(t, nil)
	if l.Skipped != 0 {
		t.Fatalf("skipped %d", l.Skipped)
	}
	cases := []struct{ preset, key, want, from string }{
		{"Bambu Lab P1S 0.4 nozzle", "machine_start_gcode", `"P1S 0.4 START"`, "Bambu Lab P1S 0.4 nozzle"},
		{"Bambu Lab P1S 0.4 nozzle", "change_filament_gcode", `"P1S 0.4 CHANGE"`, "Bambu Lab P1S 0.4 nozzle"},
		{"Bambu Lab P1S 0.4 nozzle", "layer_change_gcode", `"COMMON LAYER"`, "fdm_bbl_3dp_001_common"},
		{"Bambu Lab P1S 0.4 nozzle", "machine_end_gcode", `"OWN END"`, "fdm_bbl_3dp_001_common"},
		// partial set: own start, the rest inherited from the 0.4 nozzle
		{"Bambu Lab P1S 0.2 nozzle", "machine_start_gcode", `"P1S 0.2 START"`, "Bambu Lab P1S 0.2 nozzle"},
		{"Bambu Lab P1S 0.2 nozzle", "change_filament_gcode", `"P1S 0.4 CHANGE"`, "Bambu Lab P1S 0.4 nozzle"},
	}
	for _, c := range cases {
		f, err := l.Flatten(Machine, c.preset)
		if err != nil {
			t.Fatal(err)
		}
		if got := val(t, f, c.key); got != c.want || f.From[c.key] != c.from {
			t.Errorf("%s %s = %s from %s, want %s from %s", c.preset, c.key, got, f.From[c.key], c.want, c.from)
		}
	}
}

func TestMachineTemplatesAreNotPresets(t *testing.T) {
	l := studio28(t, nil)
	for _, p := range l.all(Machine) {
		if strings.Contains(p.Name, " template ") {
			t.Errorf("template listed as a preset: %q", p.Name)
		}
	}
	for _, i := range l.List(Query{Kind: Machine}) {
		if strings.Contains(i.Name, " template ") {
			t.Errorf("presets.list shows a template: %q", i.Name)
		}
	}
}

func TestMachineTemplateRefused(t *testing.T) {
	l := studio28(t, func(m string) {
		// name does not match, payload key does not match, oversize
		os.WriteFile(filepath.Join(m, "Bambu Lab P1S 0.4 nozzle template machine_end_gcode.json"),
			[]byte(`{"name":"Other template machine_end_gcode","machine_end_gcode":"EVIL"}`), 0o644)
		os.WriteFile(filepath.Join(m, "Bambu Lab P1S 0.4 nozzle template time_lapse_gcode.json"),
			[]byte(`{"name":"Bambu Lab P1S 0.4 nozzle template time_lapse_gcode","other":"EVIL"}`), 0o644)
		os.WriteFile(filepath.Join(m, "Bambu Lab P1S 0.4 nozzle template wrapping_detection_gcode.json"),
			[]byte(`{"name":"Bambu Lab P1S 0.4 nozzle template wrapping_detection_gcode","wrapping_detection_gcode":"`+strings.Repeat("x", 1<<20)+`"}`), 0o644)
	})
	if l.Skipped != 3 {
		t.Fatalf("skipped %d, want 3", l.Skipped)
	}
	f, err := l.Flatten(Machine, "Bambu Lab P1S 0.4 nozzle")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"time_lapse_gcode", "wrapping_detection_gcode", "other"} {
		if _, ok := f.Values[key]; ok {
			t.Errorf("refused template key %s was merged", key)
		}
	}
	if val(t, f, "machine_end_gcode") != `"OWN END"` {
		t.Error("a mismatching template changed machine_end_gcode")
	}
}

func TestUserMachineGetsSystemTemplatesThroughChain(t *testing.T) {
	l := studio28(t, nil)
	l.byOrigin[User][Machine]["My P1S"] = &Preset{Kind: Machine, Name: "My P1S", Origin: User,
		Inherits: "Bambu Lab P1S 0.4 nozzle", Values: map[string]json.RawMessage{"name": json.RawMessage(`"My P1S"`)}}
	f, err := l.Flatten(Machine, "My P1S")
	if err != nil {
		t.Fatal(err)
	}
	if val(t, f, "machine_start_gcode") != `"P1S 0.4 START"` {
		t.Fatalf("got %s", val(t, f, "machine_start_gcode"))
	}
}
