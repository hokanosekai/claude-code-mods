package commands

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// golden compares a payload with testdata/payloads/<name>.json. UPDATE_GOLDEN=1 rewrites the file: do it
// only from a capture of the real printer (Task C7), never to make a failing test pass.
func golden(t *testing.T, name string, c Command, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := json.Indent(&out, c.Payload(), "", "  "); err != nil {
		t.Fatal(err)
	}
	out.WriteByte('\n')
	path := filepath.Join("testdata", "payloads", name+".json")
	if os.Getenv("UPDATE_GOLDEN") == "1" {
		if err := os.WriteFile(path, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(want, out.Bytes()) {
		t.Fatalf("%s differs from its golden file:\n%s", name, out.String())
	}
}

func TestControlGolden(t *testing.T) {
	for _, k := range []Kind{Pause, Resume, Stop} {
		c, err := Control(k, "2001")
		golden(t, string(k), c, err)
		if c.Seq() != "2001" || c.Kind() != k {
			t.Fatalf("%+v", c)
		}
	}
	if _, err := Control(Temp, "1"); err == nil {
		t.Fatal("temp is not a control action")
	}
	if _, err := Control(Pause, ""); err == nil {
		t.Fatal("an empty sequence id must be refused")
	}
}

func TestSetTempGolden(t *testing.T) {
	c, err := SetTemp("2002", "nozzle", 220, nil)
	golden(t, "temp_nozzle", c, err)
	c, err = SetTemp("2003", "bed", 60, nil)
	golden(t, "temp_bed", c, err)
}

func TestTempBounds(t *testing.T) {
	pla := &Range{Lo: 190, Hi: 240}
	cases := []struct {
		target string
		c      int
		r      *Range
		ok     bool
		src    string
	}{
		{"nozzle", 220, nil, true, "hard"},
		{"nozzle", 300, nil, true, "hard"},
		{"nozzle", 301, nil, false, "hard"},
		{"nozzle", -1, nil, false, "hard"},
		{"nozzle", 0, pla, true, "preset"},
		{"nozzle", 190, pla, true, "preset"},
		{"nozzle", 240, pla, true, "preset"},
		{"nozzle", 241, pla, false, "preset"},
		{"nozzle", 100, pla, false, "preset"},
		{"nozzle", 250, &Range{Lo: 190, Hi: 500}, true, "hard"}, // a preset range past the hard limit is ignored
		{"bed", 110, nil, true, "hard"},
		{"bed", 111, nil, false, "hard"},
		{"bed", 60, pla, true, "hard"}, // a nozzle range never limits the bed
		{"chamber", 20, nil, false, ""},
	}
	for _, c := range cases {
		b, err := CheckTemp(c.target, c.c, c.r)
		if (err == nil) != c.ok {
			t.Errorf("%+v: err=%v", c, err)
		}
		if c.src != "" && b.Source != c.src {
			t.Errorf("%+v: source %s", c, b.Source)
		}
		if _, e := SetTemp("9", c.target, c.c, c.r); (e == nil) != c.ok {
			t.Errorf("SetTemp %+v: %v", c, e)
		}
	}
	if _, err := CheckTemp("nozzle", 400, nil); !errors.Is(err, ErrBounds) {
		t.Fatal("ErrBounds expected")
	}
}

func TestSetSlotGolden(t *testing.T) {
	c, err := SetSlot("2004", SlotParams{Global: 1, TrayInfoIdx: "GFA00", TrayType: "PLA", Color: "0a2989", TempMin: 190, TempMax: 240})
	golden(t, "ams_slot", c, err)
	c, err = SetSlot("2005", SlotParams{Global: 254, TrayInfoIdx: "GFA00", TrayType: "PLA", Color: "FFFFFFFF", TempMin: 190, TempMax: 240})
	golden(t, "ams_slot_external", c, err)
}

func TestSetSlotRefusals(t *testing.T) {
	ok := SlotParams{Global: 0, TrayInfoIdx: "GFA00", TrayType: "PLA", Color: "FFFFFF", TempMin: 190, TempMax: 240}
	mut := func(f func(*SlotParams)) SlotParams { p := ok; f(&p); return p }
	for name, p := range map[string]SlotParams{
		"ht":        mut(func(p *SlotParams) { p.Global = 130 }),
		"negative":  mut(func(p *SlotParams) { p.Global = -2 }),
		"color":     mut(func(p *SlotParams) { p.Color = "red" }),
		"idx":       mut(func(p *SlotParams) { p.TrayInfoIdx = "G\"FA" }),
		"type":      mut(func(p *SlotParams) { p.TrayType = "PLA\n" }),
		"range":     mut(func(p *SlotParams) { p.TempMin, p.TempMax = 250, 240 }),
		"too_hot":   mut(func(p *SlotParams) { p.TempMax = 400 }),
		"zero_temp": mut(func(p *SlotParams) { p.TempMin = 0 }),
	} {
		if _, err := SetSlot("1", p); err == nil {
			t.Errorf("%s must be refused", name)
		}
	}
}

func TestStartPrintGolden(t *testing.T) {
	c, err := StartPrint("2006", PrintParams{Plate: 1, FileName: "bambu-3f2a1c9d.3mf", SubtaskName: "cube", UseAMS: true, AMSMapping: []int{1, -1}})
	golden(t, "print", c, err)
	c, err = StartPrint("2007", PrintParams{Plate: 2, FileName: "bambu-3f2a1c9d.3mf", SubtaskName: "cube", UseAMS: false, AMSMapping: nil})
	golden(t, "print_no_ams", c, err)
}

func TestStartPrintRefusals(t *testing.T) {
	ok := PrintParams{Plate: 1, FileName: "a.3mf", SubtaskName: "x", AMSMapping: []int{0}}
	mut := func(f func(*PrintParams)) PrintParams { p := ok; f(&p); return p }
	for name, p := range map[string]PrintParams{
		"plate0":  mut(func(p *PrintParams) { p.Plate = 0 }),
		"slash":   mut(func(p *PrintParams) { p.FileName = "../a.3mf" }),
		"ext":     mut(func(p *PrintParams) { p.FileName = "a.gcode" }),
		"space":   mut(func(p *PrintParams) { p.FileName = "a b.3mf" }),
		"newline": mut(func(p *PrintParams) { p.SubtaskName = "x\ny" }),
		"long":    mut(func(p *PrintParams) { p.SubtaskName = strings.Repeat("é", 81) }),
		"slot":    mut(func(p *PrintParams) { p.AMSMapping = []int{200} }),
		"slot-2":  mut(func(p *PrintParams) { p.AMSMapping = []int{-2} }),
	} {
		if _, err := StartPrint("1", p); err == nil {
			t.Errorf("%s must be refused", name)
		}
	}
}

func TestParseAck(t *testing.T) {
	var v struct{ Print map[string]any }
	for _, c := range []struct {
		raw     string
		ok      bool
		success bool
		refused bool
		code    int64
	}{
		{`{"print":{"command":"pause","sequence_id":"2001","result":"success","reason":""}}`, true, true, false, 0},
		{`{"print":{"command":"pause","sequence_id":"2001","result":"fail","reason":"mqtt message verify failed"}}`, true, false, true, 0},
		{`{"print":{"command":"stop","sequence_id":"2002","result":"fail","reason":"busy"}}`, true, false, false, 0},
		{`{"print":{"command":"push_status","gcode_state":"IDLE"}}`, false, false, false, 0},
		// Seen on a P1S (fw 01.10.00.00) with developer mode off: no result, no reason, only an error code.
		{`{"print":{"command":"pause","err_code":84033543,"param":"","sequence_id":"9001"}}`, true, false, true, 84033543},
		// An unrelated reason that merely contains "verify" is not a developer-mode refusal.
		{`{"print":{"command":"stop","sequence_id":"2003","result":"fail","reason":"could not verify the nozzle"}}`, true, false, false, 0},
		// A real success of the same printer.
		{`{"print":{"command":"pause","param":"","reason":"success","result":"success","sequence_id":"9001"}}`, true, true, false, 0},
		// An unknown non-zero error code is a failure, not a developer mode refusal.
		{`{"print":{"command":"pause","err_code":12345,"sequence_id":"9002"}}`, true, false, false, 12345},
		// A zero or a non-integer code with no result is not an answer.
		{`{"print":{"command":"pause","err_code":0,"sequence_id":"9003"}}`, false, false, false, 0},
		{`{"print":{"command":"pause","err_code":"84033543","sequence_id":"9003"}}`, false, false, false, 0},
		// A non-zero code next to a success is still a failure.
		{`{"print":{"command":"pause","result":"success","err_code":12345,"sequence_id":"9004"}}`, true, false, false, 12345},
	} {
		v.Print = nil
		if err := json.Unmarshal([]byte(c.raw), &v); err != nil {
			t.Fatal(err)
		}
		a, ok := ParseAck(v.Print)
		if ok != c.ok || a.OK() != c.success || a.FirmwareRefusal() != c.refused || a.ErrCode != c.code {
			t.Errorf("%s: %+v ok=%v", c.raw, a, ok)
		}
	}
}
