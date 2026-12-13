package presets

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func flats(t *testing.T) (*Flat, []*Flat) {
	t.Helper()
	l := scan(t)
	p, err := l.Flatten(Process, "My Draft")
	if err != nil {
		t.Fatal(err)
	}
	f, err := l.Flatten(Filament, "Test PLA @P1S - Copy")
	if err != nil {
		t.Fatal(err)
	}
	return p, []*Flat{f}
}

func TestApplyWritesScalarsAndKeepsArrayLength(t *testing.T) {
	p, fs := flats(t)
	applied, err := Apply(p, fs, []Override{
		{Key: "layer_height", Value: 0.12, Reason: "fine details"},
		{Key: "sparse_infill_density", Value: 25.0},
		{Key: "enable_support", Value: true},
		{Key: "brim_type", Value: "outer_only"},
		{Key: "outer_wall_speed", Value: 80.0},
		{Key: "nozzle_temperature", Value: 225.0},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(applied) != 6 || applied[0].Reason != "fine details" || applied[0].Target != Process || applied[5].Target != Filament {
		t.Fatalf("applied %+v", applied)
	}
	for key, want := range map[string]string{"layer_height": `"0.12"`, "sparse_infill_density": `"25%"`, "enable_support": `"1"`, "brim_type": `"outer_only"`, "outer_wall_speed": `["80","80"]`} {
		if got := val(t, p, key); got != want {
			t.Errorf("%s = %s want %s", key, got, want)
		}
	}
	if got := val(t, fs[0], "nozzle_temperature"); got != `["225","225"]` {
		t.Fatalf("filament temp %s", got)
	}
	if p.From["layer_height"] != "override" {
		t.Fatal("provenance must say override")
	}
}

func TestApplyRefusals(t *testing.T) {
	cases := []struct {
		name string
		ov   Override
		code string
	}{
		{"unknown key", Override{Key: "machine_start_gcode", Value: "M104 S300"}, "not_allowed"},
		{"a key that merely sounds safe", Override{Key: "filament_start_gcode", Value: "x"}, "not_allowed"},
		{"layer too thick", Override{Key: "layer_height", Value: 2.0}, "out_of_range"},
		{"not an integer", Override{Key: "wall_loops", Value: 2.5}, "bad_value"},
		{"enum miss", Override{Key: "support_type", Value: "organic"}, "bad_value"},
		{"bool as text", Override{Key: "enable_support", Value: "yes"}, "bad_value"},
		{"nozzle over the hard bound", Override{Key: "nozzle_temperature", Value: 301.0}, "out_of_range"},
		{"nozzle over the filament range", Override{Key: "nozzle_temperature", Value: 250.0}, "out_of_range"},
		{"nozzle under the filament range", Override{Key: "nozzle_temperature_initial_layer", Value: 150.0}, "out_of_range"},
		{"bed over the hard bound", Override{Key: "hot_plate_temp", Value: 111.0}, "out_of_range"},
		{"percent over 100", Override{Key: "sparse_infill_density", Value: 120.0}, "out_of_range"},
		{"object value", Override{Key: "layer_height", Value: map[string]any{"a": 1}}, "bad_value"},
		{"percent NaN", Override{Key: "sparse_infill_density", Value: "NaN"}, "bad_value"},
		{"percent Inf", Override{Key: "sparse_infill_density", Value: "+Inf%"}, "bad_value"},
		{"percent hex float", Override{Key: "sparse_infill_density", Value: "0x1p4"}, "bad_value"},
		{"number NaN as text", Override{Key: "layer_height", Value: "nan"}, "bad_value"},
		{"number with separators", Override{Key: "outer_wall_speed", Value: "1_0"}, "bad_value"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p, fs := flats(t)
			before := val(t, p, "layer_height")
			_, err := Apply(p, fs, []Override{{Key: "wall_loops", Value: 4.0}, c.ov})
			var oe *OverrideError
			if !errors.As(err, &oe) || oe.Code != c.code {
				t.Fatalf("got %v, want code %s", err, c.code)
			}
			if val(t, p, "layer_height") != before || val(t, p, "wall_loops") != `"3"` {
				t.Fatal("a refused batch must change nothing")
			}
		})
	}
}

func TestEveryWhitelistKeyHasAValueTheSpecAccepts(t *testing.T) {
	sample := map[valueType]any{tInt: 2.0, tFloat: 0.4, tBool: true, tPercent: 10.0}
	for _, k := range AllowedKeys() {
		s := whitelist[k]
		v := sample[s.typ]
		if s.typ == tEnum {
			v = s.enum[0]
		}
		if s.max > 0 && s.typ == tFloat && s.min > 0.4 {
			v = s.min
		}
		if _, err := format(s, v); err != nil {
			t.Errorf("%s: %v", k, err)
		}
	}
}

func TestPercentTextIsWrittenCanonically(t *testing.T) {
	p, fs := flats(t)
	if _, err := Apply(p, fs, []Override{{Key: "sparse_infill_density", Value: " 025.50 % "}}); err != nil {
		t.Fatal(err)
	}
	if got := val(t, p, "sparse_infill_density"); got != `"25.5%"` {
		t.Fatalf("got %s", got)
	}
}

func TestCheckNeedsNoPreset(t *testing.T) {
	if err := Check([]Override{{Key: "layer_height", Value: 0.12}}); err != nil {
		t.Fatal(err)
	}
	var oe *OverrideError
	if err := Check([]Override{{Key: "machine_start_gcode", Value: "x"}}); !errors.As(err, &oe) || oe.Code != "not_allowed" {
		t.Fatalf("%v", err)
	}
}

func TestNegativeZeroIsWrittenAsZero(t *testing.T) {
	p, fs := flats(t)
	if _, err := Apply(p, fs, []Override{{Key: "brim_width", Value: math.Copysign(0, -1)}, {Key: "support_threshold_angle", Value: "-0"}}); err != nil {
		t.Fatal(err)
	}
	if val(t, p, "brim_width") != `"0"` || val(t, p, "support_threshold_angle") != `"0"` {
		t.Fatalf("%s %s", val(t, p, "brim_width"), val(t, p, "support_threshold_angle"))
	}
}

func TestFilamentOverrideWithoutFilamentIsRefused(t *testing.T) {
	p, _ := flats(t)
	_, err := Apply(p, nil, []Override{{Key: "nozzle_temperature", Value: 220.0}})
	var oe *OverrideError
	if !errors.As(err, &oe) || oe.Code != "bad_value" {
		t.Fatalf("got %v", err)
	}
}

func TestReasonIsCleanedAndBounded(t *testing.T) {
	p, fs := flats(t)
	applied, err := Apply(p, fs, []Override{{Key: "layer_height", Value: 0.12, Reason: "a\nb‮" + strings.Repeat("x", 1000)}})
	if err != nil {
		t.Fatal(err)
	}
	r := applied[0].Reason
	if strings.ContainsAny(r, "\n‮") || len([]rune(r)) > MaxReason {
		t.Fatalf("reason %q", r)
	}
}
