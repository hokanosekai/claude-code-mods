package state

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func fixture(t *testing.T) map[string]any {
	t.Helper()
	b, err := os.ReadFile("testdata/p1s_synthetic.json")
	if err != nil {
		t.Fatal(err)
	}
	return obj(t, string(b))["print"].(map[string]any)
}

func TestNormalizeP1S(t *testing.T) {
	at := time.UnixMilli(1_700_000_000_000)
	s := Normalize(fixture(t), Meta{ID: "main", Serial: "01P00A12AB12", Model: "P1S", Connection: "online", LastMessage: &at})
	if s.ID != "main" || s.Serial4 != "AB12" || s.Model != "P1S" || s.Connection != "online" || s.Commands != "unknown" {
		t.Fatalf("meta %+v", s)
	}
	if *s.LastMessageAt != 1_700_000_000_000 {
		t.Fatalf("last %v", *s.LastMessageAt)
	}
	j := s.Job
	if j.State != "RUNNING" || *j.Percent != 62 || *j.RemainingMin != 74 || *j.Layer != 87 || *j.TotalLayers != 140 || *j.File != "benchy_PLA" {
		t.Fatalf("job %+v", j)
	}
	if *s.Temps.Nozzle.Current != 219.6 || *s.Temps.Nozzle.Target != 220 || s.Temps.Chamber != nil {
		t.Fatalf("temps %+v", s.Temps)
	}
	if len(s.AMS) != 1 || *s.AMS[0].HumidityLevel != 2 || s.AMS[0].HumidityPct != nil || *s.AMS[0].Temp != 28.1 {
		t.Fatalf("ams %+v", s.AMS)
	}
	sl := s.AMS[0].Slots
	if len(sl) != 4 || sl[0].Global != 0 || *sl[0].Remain != 78 || *sl[0].Color != "0A2989FF" || *sl[0].Brand != "PLA Basic" {
		t.Fatalf("slot0 %+v", sl[0])
	}
	if sl[2].Remain != nil {
		t.Fatalf("remain -1 must be null, got %v", *sl[2].Remain)
	}
	if !sl[3].Empty || sl[3].Type != nil {
		t.Fatalf("slot3 %+v", sl[3])
	}
	if s.External == nil || s.External.Global != 254 || *s.External.Type != "TPU" || s.External.PresetID != nil {
		t.Fatalf("external %+v", s.External)
	}
	if s.ActiveSlot.Kind != "ams" || *s.ActiveSlot.Global != 0 {
		t.Fatalf("active %+v", s.ActiveSlot)
	}
	if len(s.Errors) != 1 || s.Errors[0].Code != "0300_0100_0001_0007" {
		t.Fatalf("errors %+v", s.Errors)
	}
}

func TestNormalizeActiveSlotSpecialValues(t *testing.T) {
	p := fixture(t)
	p["ams"].(map[string]any)["tray_now"] = "254"
	if s := Normalize(p, Meta{ID: "main", Model: "P1S"}); s.ActiveSlot.Kind != "external" {
		t.Fatalf("254: %+v", s.ActiveSlot)
	}
	p["ams"].(map[string]any)["tray_now"] = "255"
	if s := Normalize(p, Meta{ID: "main", Model: "P1S"}); s.ActiveSlot.Kind != "none" {
		t.Fatalf("255: %+v", s.ActiveSlot)
	}
}

func TestNormalizeA1HasNoChamberAndUnknownState(t *testing.T) {
	p := fixture(t)
	p["gcode_state"] = "SOMETHING_NEW"
	s := Normalize(p, Meta{ID: "main", Model: "A1"})
	if s.Temps.Chamber != nil || s.Job.State != "UNKNOWN" {
		t.Fatalf("%+v %+v", s.Temps, s.Job)
	}
}

func TestNormalizePrintErrorCode(t *testing.T) {
	p := fixture(t)
	p["hms"] = []any{}
	p["print_error"] = float64(0x0300400C)
	s := Normalize(p, Meta{ID: "main", Model: "P1S"})
	if len(s.Errors) != 1 || s.Errors[0].Code != "0300_400C" {
		t.Fatalf("%+v", s.Errors)
	}
}

// The checks below mirror the receiving side (hooks/proto.ts toState).

func TestNormalizeClampsPercentAndRemain(t *testing.T) {
	p := fixture(t)
	p["mc_percent"] = float64(250)
	p["ams"].(map[string]any)["ams"].([]any)[0].(map[string]any)["tray"].([]any)[0].(map[string]any)["remain"] = float64(300)
	p["ams"].(map[string]any)["ams"].([]any)[0].(map[string]any)["humidity_raw"] = "130"
	s := Normalize(p, Meta{ID: "main", Model: "P1S"})
	if *s.Job.Percent != 100 || *s.AMS[0].Slots[0].Remain != 100 || *s.AMS[0].HumidityPct != 100 {
		t.Fatalf("not clamped: %v %v %v", *s.Job.Percent, *s.AMS[0].Slots[0].Remain, *s.AMS[0].HumidityPct)
	}
	p["mc_percent"] = float64(-5)
	if s := Normalize(p, Meta{ID: "main", Model: "P1S"}); *s.Job.Percent != 0 {
		t.Fatalf("negative percent: %v", *s.Job.Percent)
	}
}

func TestNormalizeDropsBadIndexes(t *testing.T) {
	p := fixture(t)
	units := p["ams"].(map[string]any)["ams"].([]any)
	units[0].(map[string]any)["tray"] = []any{
		map[string]any{"id": "1.5", "tray_type": "PLA"},
		map[string]any{"id": "-1", "tray_type": "PLA"},
		map[string]any{"id": "2", "tray_type": "PETG"},
	}
	p["ams"].(map[string]any)["ams"] = append(units,
		map[string]any{"id": "-2"},
		map[string]any{"id": "0.5"},
		map[string]any{"humidity": "1"},
	)
	s := Normalize(p, Meta{ID: "main", Model: "P1S"})
	if len(s.AMS) != 1 {
		t.Fatalf("bad ams ids kept: %+v", s.AMS)
	}
	if len(s.AMS[0].Slots) != 1 || s.AMS[0].Slots[0].Local != 2 || s.AMS[0].Slots[0].Global != 2 {
		t.Fatalf("bad slot ids kept: %+v", s.AMS[0].Slots)
	}
	for _, v := range []string{"-3", "1.5"} {
		p["ams"].(map[string]any)["tray_now"] = v
		if s := Normalize(p, Meta{ID: "main", Model: "P1S"}); s.ActiveSlot.Kind != "none" {
			t.Fatalf("tray_now %s: %+v", v, s.ActiveSlot)
		}
	}
}

func TestNormalizeBoundsStrings(t *testing.T) {
	p := fixture(t)
	p["subtask_name"] = strings.Repeat("é", 500)
	s := Normalize(p, Meta{ID: "main", Model: "P1S"})
	if n := len([]rune(*s.Job.File)); n != 200 {
		t.Fatalf("file length %d", n)
	}
}

func hmsCodes(s PrinterState) []string {
	var out []string
	for _, e := range s.Errors {
		out = append(out, e.Code)
	}
	return out
}

func TestNormalizeSkipsInvalidHMSEntries(t *testing.T) {
	p := fixture(t)
	p["hms"] = []any{
		map[string]any{"attr": float64(-1), "code": float64(1)},
		map[string]any{"attr": float64(1e12), "code": float64(1)},
		"not an object",
		map[string]any{"attr": float64(1)},
		map[string]any{"code": float64(1)},
		map[string]any{"attr": 1.5, "code": float64(1)},
		map[string]any{"attr": float64(50331904), "code": float64(65543)},
	}
	got := hmsCodes(Normalize(p, Meta{ID: "main", Model: "P1S"}))
	if len(got) != 1 || got[0] != "0300_0100_0001_0007" {
		t.Fatalf("got %v", got)
	}
}

func TestNormalizeIgnoresInvalidPrintError(t *testing.T) {
	for _, v := range []any{float64(-1), float64(1e12), 1.5, "x", nil, float64(0)} {
		p := fixture(t)
		p["hms"] = []any{}
		p["print_error"] = v
		if got := hmsCodes(Normalize(p, Meta{ID: "main", Model: "P1S"})); len(got) != 0 {
			t.Fatalf("print_error %v gave %v", v, got)
		}
	}
}

func TestNormalizeSerial4OnlyAlphanumeric(t *testing.T) {
	for serial, want := range map[string]string{"01P00A12AB12": "AB12", "01P00A12A-12": "", "01P00A12Aé12": "", "AB1": "", "": ""} {
		if got := Normalize(fixture(t), Meta{ID: "main", Serial: serial, Model: "P1S"}).Serial4; got != want {
			t.Fatalf("serial %q: got %q want %q", serial, got, want)
		}
	}
}

func TestNormalizeChamberOnlyForX1(t *testing.T) {
	for _, model := range []string{"X1", "X1C"} {
		s := Normalize(fixture(t), Meta{ID: "main", Model: model})
		if s.Temps.Chamber == nil || *s.Temps.Chamber != 31 {
			t.Errorf("%s chamber %v", model, s.Temps.Chamber)
		}
	}
	for _, model := range []string{"P1S", "P1P", "A1", "A1M"} {
		if s := Normalize(fixture(t), Meta{ID: "main", Model: model}); s.Temps.Chamber != nil {
			t.Errorf("%s chamber must be null, got %v", model, *s.Temps.Chamber)
		}
	}
}

// An echo of a command can carry the account id: it never reaches the mod's state.
func TestNormalizeNeverForwardsUnknownEchoFields(t *testing.T) {
	raw := map[string]any{"gcode_state": "RUNNING", "user_id": "1234567890", "command": "project_file", "sequence_id": "9", "err_code": 5.0, "url": "ftp://x.3mf", "unknown_field": "zzz"}
	b, err := json.Marshal(Normalize(raw, Meta{ID: "main", Serial: "01P00A123456", Connection: "online"}))
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"1234567890", "user_id", "unknown_field", "zzz", "ftp://"} {
		if strings.Contains(string(b), leak) {
			t.Fatalf("%q leaked into the state: %s", leak, b)
		}
	}
}
