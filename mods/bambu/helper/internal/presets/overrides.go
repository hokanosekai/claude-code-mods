package presets

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

type valueType int

const (
	tInt valueType = iota
	tFloat
	tBool
	tPercent
	tEnum
)

type spec struct {
	target Kind // process keys go to the process preset, temperature keys to every filament
	typ    valueType
	array  bool // stored as an array of strings (one value per extruder variant) in the real presets
	min    float64
	max    float64
	enum   []string
	nozzle bool // checked against the filament's nozzle temperature range
}

const (
	hardNozzleMax = 300.0
	hardBedMax    = 110.0
)

var (
	infillPatterns = []string{"grid", "gyroid", "line", "concentric", "zig-zag", "lightning", "adaptivecubic", "3dhoneycomb", "tri-hexagon", "crosshatch", "2dlattice", "cubic", "honeycomb", "triangles"}
	supportTypes   = []string{"normal(auto)", "tree(auto)", "normal(manual)", "tree(manual)"}
	brimTypes      = []string{"auto_brim", "brim_ears", "outer_only", "inner_only", "outer_and_inner", "no_brim"}
	ironingTypes   = []string{"no ironing", "top", "topmost", "solid"}
)

// whitelist is the closed list of keys a caller may change (spec section 6). The names are the real keys of
// Bambu Studio 02.08.04.57 presets (checked against its system profiles and a sliced project, see M3).
var whitelist = map[string]spec{
	"layer_height":                 {target: Process, typ: tFloat, min: 0.04, max: 0.8},
	"initial_layer_print_height":   {target: Process, typ: tFloat, min: 0.04, max: 0.8},
	"top_shell_layers":             {target: Process, typ: tInt, min: 0, max: 50},
	"bottom_shell_layers":          {target: Process, typ: tInt, min: 0, max: 50},
	"wall_loops":                   {target: Process, typ: tInt, min: 1, max: 20},
	"sparse_infill_density":        {target: Process, typ: tPercent, min: 0, max: 100},
	"sparse_infill_pattern":        {target: Process, typ: tEnum, enum: infillPatterns},
	"enable_support":               {target: Process, typ: tBool},
	"support_type":                 {target: Process, typ: tEnum, enum: supportTypes},
	"support_threshold_angle":      {target: Process, typ: tInt, min: 0, max: 90},
	"support_interface_top_layers": {target: Process, typ: tInt, min: 0, max: 10},
	"brim_type":                    {target: Process, typ: tEnum, enum: brimTypes},
	"brim_width":                   {target: Process, typ: tFloat, min: 0, max: 30},
	"outer_wall_speed":             {target: Process, typ: tFloat, array: true, min: 1, max: 500},
	"inner_wall_speed":             {target: Process, typ: tFloat, array: true, min: 1, max: 500},
	"sparse_infill_speed":          {target: Process, typ: tFloat, array: true, min: 1, max: 500},
	"ironing_type":                 {target: Process, typ: tEnum, enum: ironingTypes},

	"nozzle_temperature":                {target: Filament, typ: tFloat, array: true, min: 0, max: hardNozzleMax, nozzle: true},
	"nozzle_temperature_initial_layer":  {target: Filament, typ: tFloat, array: true, min: 0, max: hardNozzleMax, nozzle: true},
	"hot_plate_temp":                    {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"hot_plate_temp_initial_layer":      {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"cool_plate_temp":                   {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"cool_plate_temp_initial_layer":     {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"eng_plate_temp":                    {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"eng_plate_temp_initial_layer":      {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"textured_plate_temp":               {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
	"textured_plate_temp_initial_layer": {target: Filament, typ: tFloat, array: true, min: 0, max: hardBedMax},
}

// EnumValues returns the accepted values of an enum key of the whitelist, nil for any other key.
func EnumValues(key string) []string {
	return append([]string(nil), whitelist[key].enum...)
}

// AllowedKeys lists the whitelist for tests and tool descriptions.
func AllowedKeys() []string {
	out := make([]string, 0, len(whitelist))
	for k := range whitelist {
		out = append(out, k)
	}
	return out
}

// MaxReason bounds the free-text reason an override carries.
const MaxReason = 200

type Override struct {
	Key    string
	Value  any // string, float64 or bool, as decoded from JSON
	Reason string
}

type Applied struct {
	Key, Value, Reason string
	Target             Kind
}

type OverrideError struct {
	Key  string
	Code string // not_allowed, bad_value, out_of_range
	Msg  string
}

func (e *OverrideError) Error() string { return fmt.Sprintf("%s: %s: %s", e.Code, e.Key, e.Msg) }

// Apply validates every override against the whitelist and writes the values into proc and the filaments.
// Nothing is changed when one override is refused. Array keys get the value in every element, keeping their length.
func Apply(proc *Flat, fils []*Flat, ovs []Override) ([]Applied, error) {
	jobs, err := check(fils, ovs)
	if err != nil {
		return nil, err
	}
	for _, j := range jobs {
		if j.s.target == Filament && len(fils) == 0 {
			return nil, &OverrideError{j.o.Key, "bad_value", "no filament to apply this setting to"}
		}
	}
	var applied []Applied
	for _, j := range jobs {
		targets := fils
		if j.s.target == Process {
			targets = []*Flat{proc}
		}
		for _, f := range targets {
			f.Values[j.o.Key] = encode(f.Values[j.o.Key], j.s, j.val)
			f.From[j.o.Key] = "override"
		}
		applied = append(applied, Applied{Key: j.o.Key, Value: j.val, Reason: j.o.Reason, Target: j.s.target})
	}
	return applied, nil
}

// Check is the part of Apply that needs no preset: whitelist, type, enumeration and the hard bounds. It is cheap,
// so a slice request can be refused before anything is read from disk. The filament nozzle range is left to Apply.
func Check(ovs []Override) error {
	_, err := check(nil, ovs)
	return err
}

type checked struct {
	o   Override
	s   spec
	val string
}

func check(fils []*Flat, ovs []Override) ([]checked, error) {
	var jobs []checked
	for _, o := range ovs {
		s, ok := whitelist[o.Key]
		if !ok {
			return nil, &OverrideError{o.Key, "not_allowed", "key is not in the override whitelist"}
		}
		val, err := format(s, o.Value)
		if err != nil {
			return nil, &OverrideError{o.Key, "bad_value", err.Error()}
		}
		if s.typ == tInt || s.typ == tFloat || s.typ == tPercent {
			n, _ := strconv.ParseFloat(strings.TrimSuffix(val, "%"), 64)
			if n < s.min || n > s.max {
				return nil, &OverrideError{o.Key, "out_of_range", fmt.Sprintf("%s is outside %g..%g", val, s.min, s.max)}
			}
			if s.nozzle {
				for _, f := range fils {
					if lo, hi, ok := nozzleRange(f); ok && (n < lo || n > hi) {
						return nil, &OverrideError{o.Key, "out_of_range", fmt.Sprintf("%s is outside the filament range %g..%g of %q", val, lo, hi, f.Name)}
					}
				}
			}
		}
		o.Reason = untrusted.Clean(o.Reason, MaxReason)
		jobs = append(jobs, checked{o, s, val})
	}
	return jobs, nil
}

// parseNumber reads a decimal number a person or a model typed. NaN, infinities, hex floats and digit
// separators parse in Go but are never a setting value.
func parseNumber(t string) (float64, error) {
	t = strings.TrimSpace(t)
	if t == "" || strings.ContainsAny(t, "xXpP_") {
		return 0, fmt.Errorf("expected a decimal number")
	}
	n, err := strconv.ParseFloat(t, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return 0, fmt.Errorf("expected a finite decimal number")
	}
	return n, nil
}

// format turns a JSON value into the string Studio stores, checking its type and enum.
func format(s spec, v any) (string, error) {
	switch s.typ {
	case tBool:
		switch x := v.(type) {
		case bool:
			if x {
				return "1", nil
			}
			return "0", nil
		case float64:
			if x == 0 || x == 1 {
				return strconv.Itoa(int(x)), nil
			}
		}
		return "", fmt.Errorf("expected a boolean")
	case tEnum:
		str, ok := v.(string)
		if !ok {
			return "", fmt.Errorf("expected a string")
		}
		for _, e := range s.enum {
			if e == str {
				return str, nil
			}
		}
		return "", fmt.Errorf("expected one of %s", strings.Join(s.enum, ", "))
	case tPercent:
		switch x := v.(type) {
		case float64:
			if !math.IsNaN(x) && !math.IsInf(x, 0) {
				return num(x) + "%", nil
			}
		case string:
			if n, err := parseNumber(strings.TrimSuffix(strings.TrimSpace(x), "%")); err == nil {
				return num(n) + "%", nil
			}
		}
		return "", fmt.Errorf("expected a percentage such as 15 or \"15%%\"")
	default: // tInt, tFloat
		var n float64
		switch x := v.(type) {
		case float64:
			n = x
		case string:
			p, err := parseNumber(x)
			if err != nil {
				return "", fmt.Errorf("expected a number")
			}
			n = p
		default:
			return "", fmt.Errorf("expected a number")
		}
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return "", fmt.Errorf("expected a finite number")
		}
		if s.typ == tInt && n != math.Trunc(n) {
			return "", fmt.Errorf("expected an integer")
		}
		return num(n), nil
	}
}

func encode(old json.RawMessage, s spec, val string) json.RawMessage {
	if !s.array {
		b, _ := json.Marshal(val)
		return b
	}
	n := 1
	var arr []string
	if json.Unmarshal(old, &arr) == nil && len(arr) > 0 {
		n = len(arr)
	}
	out := make([]string, n)
	for i := range out {
		out[i] = val
	}
	b, _ := json.Marshal(out)
	return b
}

// nozzleRange reads the filament's nozzle temperature range (first element of the arrays).
func nozzleRange(f *Flat) (lo, hi float64, ok bool) {
	l, ok1 := f.Strings("nozzle_temperature_range_low")
	h, ok2 := f.Strings("nozzle_temperature_range_high")
	if !ok1 || !ok2 || len(l) == 0 || len(h) == 0 {
		return 0, 0, false
	}
	a, e1 := strconv.ParseFloat(l[0], 64)
	b, e2 := strconv.ParseFloat(h[0], 64)
	if e1 != nil || e2 != nil || a > b {
		return 0, 0, false
	}
	return a, b, true
}

// num writes a number as Studio stores it. Negative zero reads as 0.
func num(n float64) string {
	if n == 0 {
		n = 0
	}
	return strconv.FormatFloat(n, 'f', -1, 64)
}
