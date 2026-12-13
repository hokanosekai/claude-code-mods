package state

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type Meta struct {
	ID          string
	Serial      string
	Model       string
	Connection  string
	Retry       *Retry
	LastMessage *time.Time
	Commands    string
}

var jobStates = map[string]bool{"IDLE": true, "PREPARE": true, "RUNNING": true, "PAUSE": true, "FINISH": true, "FAILED": true}

// maxStr bounds stored strings by code point, like the receiving side does.
const maxStr = 200

func num(v any) *float64 {
	var f float64
	switch x := v.(type) {
	case float64:
		f = x
	case int:
		f = float64(x)
	case string:
		p, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		if err != nil {
			return nil
		}
		f = p
	default:
		return nil
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

// pct is num clamped to 0..100.
func pct(v any) *float64 {
	f := num(v)
	if f == nil {
		return nil
	}
	c := math.Min(100, math.Max(0, *f))
	return &c
}

func str(v any) *string {
	s, ok := v.(string)
	if !ok || s == "" {
		return nil
	}
	if utf8.RuneCountInString(s) > maxStr {
		s = string([]rune(s)[:maxStr])
	}
	return &s
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

// index reads a non-negative integer index (AMS id, tray id, tray_now). Anything else is not an index.
func index(v any) (int, bool) {
	f := num(v)
	if f == nil || *f < 0 || *f != math.Trunc(*f) || *f > math.MaxInt32 {
		return 0, false
	}
	return int(*f), true
}

func intOf(v any, def int) int {
	if f := num(v); f != nil {
		return int(*f)
	}
	return def
}

func slot(t map[string]any, global, local int) Slot {
	s := Slot{Global: global, Local: local}
	s.Type = str(t["tray_type"])
	s.Empty = s.Type == nil
	if s.Empty {
		return s
	}
	s.Brand = str(t["tray_sub_brands"])
	s.Color = str(t["tray_color"])
	if r := pct(t["remain"]); r != nil && *num(t["remain"]) >= 0 {
		s.Remain = r
	}
	s.PresetID = str(t["tray_info_idx"])
	return s
}

// Normalize turns the merged "print" object into the mod's PrinterState.
func Normalize(p map[string]any, m Meta) PrinterState {
	s := PrinterState{ID: m.ID, Model: m.Model, Connection: m.Connection, Commands: m.Commands, Retry: m.Retry}
	if s.Connection == "" {
		s.Connection = "connecting"
	}
	if s.Commands == "" {
		s.Commands = "unknown"
	}
	if len(m.Serial) >= 4 && isAlnum(m.Serial[len(m.Serial)-4:]) {
		s.Serial4 = m.Serial[len(m.Serial)-4:]
	}
	if m.LastMessage != nil {
		ms := m.LastMessage.UnixMilli()
		s.LastMessageAt = &ms
	}

	state, _ := p["gcode_state"].(string)
	if !jobStates[state] {
		state = "UNKNOWN"
	}
	s.Job = Job{
		State:        state,
		Percent:      pct(p["mc_percent"]),
		RemainingMin: num(p["mc_remaining_time"]),
		Layer:        num(p["layer_num"]),
		TotalLayers:  num(p["total_layer_num"]),
		File:         str(p["subtask_name"]),
	}

	s.Temps = Temps{
		Nozzle: Temp{Current: num(p["nozzle_temper"]), Target: num(p["nozzle_target_temper"])},
		Bed:    Temp{Current: num(p["bed_temper"]), Target: num(p["bed_target_temper"])},
	}
	if m.Model != "A1" && m.Model != "A1M" {
		s.Temps.Chamber = num(p["chamber_temper"])
	}

	s.AMS = []AMS{}
	amsRoot := asMap(p["ams"])
	if units, ok := amsRoot["ams"].([]any); ok {
		for _, u := range units {
			um := asMap(u)
			if um == nil {
				continue
			}
			id, ok := index(um["id"])
			if !ok {
				continue
			}
			a := AMS{ID: id, HumidityLevel: num(um["humidity"]), HumidityPct: pct(um["humidity_raw"]), Temp: num(um["temp"]), Slots: []Slot{}}
			if trays, ok := um["tray"].([]any); ok {
				for _, t := range trays {
					tm := asMap(t)
					if tm == nil {
						continue
					}
					local, ok := index(tm["id"])
					if !ok {
						continue
					}
					a.Slots = append(a.Slots, slot(tm, GlobalIndex(id, local), local))
				}
			}
			s.AMS = append(s.AMS, a)
		}
	}

	if vt := asMap(p["vt_tray"]); vt != nil {
		ext := slot(vt, 254, 0)
		s.External = &ext
	}

	s.ActiveSlot = ActiveSlot{Kind: "none"}
	if n, ok := index(amsRoot["tray_now"]); ok {
		switch n {
		case 254:
			s.ActiveSlot = ActiveSlot{Kind: "external"}
		case 255:
		default:
			s.ActiveSlot = ActiveSlot{Kind: "ams", Global: &n}
		}
	}

	s.Errors = []Error{}
	if hms, ok := p["hms"].([]any); ok {
		for _, h := range hms {
			hm := asMap(h)
			attr, ok1 := u32(hm["attr"])
			code, ok2 := u32(hm["code"])
			if hm == nil || !ok1 || !ok2 {
				continue
			}
			s.Errors = append(s.Errors, Error{Code: fmt.Sprintf("%04X_%04X_%04X_%04X", attr>>16, attr&0xFFFF, code>>16, code&0xFFFF)})
		}
	}
	if u, ok := u32(p["print_error"]); ok && u != 0 {
		s.Errors = append(s.Errors, Error{Code: fmt.Sprintf("%04X_%04X", u>>16, u&0xFFFF)})
	}
	return s
}

// GlobalIndex is the slot index ams_mapping and tray_now use: unit * 4 + tray.
// AMS lite and AMS HT ids are to be checked on real samples (spec §4) before trusting this for them.
func GlobalIndex(unit, local int) int { return unit*4 + local }

// u32 reads a finite integer in 0..MaxUint32 (HMS attr and code, print_error).
func u32(v any) (uint32, bool) {
	f := num(v)
	if f == nil || *f < 0 || *f != math.Trunc(*f) || *f > math.MaxUint32 {
		return 0, false
	}
	return uint32(*f), true
}

func isAlnum(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z') {
			return false
		}
	}
	return true
}
