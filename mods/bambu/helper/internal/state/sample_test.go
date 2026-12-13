package state

import (
	"os"
	"path/filepath"
	"testing"
)

func loadSamplePrint(t *testing.T, f string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	p, ok := obj(t, string(b))["print"].(map[string]any)
	if !ok {
		t.Fatalf("%s: no print object", f)
	}
	return p
}

func TestNormalizeRealSamples(t *testing.T) {
	files, _ := filepath.Glob("../../../docs/samples/*.json")
	if len(files) == 0 {
		t.Skip("no real sample yet")
	}
	for _, f := range files {
		p := loadSamplePrint(t, f)
		s := Normalize(p, Meta{ID: "main", Model: "P1S", Connection: "online"})
		if s.Job.State == "UNKNOWN" {
			t.Errorf("%s: gcode_state not recognized: %v", f, p["gcode_state"])
		}
		if s.Temps.Nozzle.Current == nil || s.Temps.Bed.Current == nil {
			t.Errorf("%s: temperatures missing", f)
		}
		if len(s.AMS) == 0 {
			t.Logf("%s: no AMS in sample", f)
		}
	}
}

func TestNormalizeP1SCapture(t *testing.T) {
	s := Normalize(loadSamplePrint(t, "../../../docs/samples/P1S-01.10.00.00.json"), Meta{ID: "main", Model: "P1S", Connection: "online"})
	if s.Job.State != "RUNNING" {
		t.Errorf("state %q", s.Job.State)
	}
	if s.Temps.Nozzle.Current == nil || s.Temps.Bed.Current == nil {
		t.Errorf("temps %+v", s.Temps)
	}
	if s.Temps.Chamber != nil {
		t.Errorf("P1S chamber must be null, got %v", *s.Temps.Chamber)
	}
	if len(s.AMS) != 1 || len(s.AMS[0].Slots) != 4 {
		t.Fatalf("ams %+v", s.AMS)
	}
	for i, sl := range s.AMS[0].Slots {
		if sl.Global != i {
			t.Errorf("slot %d global %d", i, sl.Global)
		}
	}
	a := s.AMS[0]
	if a.HumidityLevel == nil || *a.HumidityLevel != 2 || a.HumidityPct == nil || *a.HumidityPct != 33 {
		t.Errorf("humidity %+v %+v", a.HumidityLevel, a.HumidityPct)
	}
	if s.ActiveSlot.Kind != "ams" || s.ActiveSlot.Global == nil || *s.ActiveSlot.Global != 3 {
		t.Errorf("active %+v", s.ActiveSlot)
	}
	if s.External == nil || !s.External.Empty || s.External.Type != nil {
		t.Errorf("external %+v", s.External)
	}
	j := s.Job
	if j.Percent == nil || *j.Percent != 55 || j.RemainingMin == nil || *j.RemainingMin != 112 ||
		j.Layer == nil || *j.Layer != 60 || j.TotalLayers == nil || *j.TotalLayers != 159 ||
		j.File == nil || *j.File != "sample_plate_1" {
		t.Errorf("job %+v", j)
	}
	if len(s.Errors) != 0 {
		t.Errorf("errors %+v", s.Errors)
	}
}
