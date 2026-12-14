package actions

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

// filamentIndex maps every filament_id (the tray_info_idx of a slot) to its preset, user presets first, in one pass.
// It is built once per library: a temp prepare then costs a lookup, not a flatten of every preset.
func (m *Manager) filamentIndex(lib *presets.Library) map[string]*presets.Flat {
	m.idxMu.Lock()
	defer m.idxMu.Unlock()
	if m.idx != nil && m.idxLib == lib {
		return m.idx
	}
	idx := map[string]*presets.Flat{}
	for _, it := range lib.List(presets.Query{Kind: presets.Filament}) {
		f, err := lib.Flatten(presets.Filament, it.Name)
		if err != nil {
			continue
		}
		if s, ok := f.Strings("filament_id"); ok && len(s) > 0 && s[0] != "" {
			if _, seen := idx[s[0]]; !seen {
				idx[s[0]] = f
			}
		}
	}
	m.idxLib, m.idx = lib, idx
	return idx
}

func intRange(f *presets.Flat) (lo, hi int, ok bool) {
	l, ok1 := f.Strings("nozzle_temperature_range_low")
	h, ok2 := f.Strings("nozzle_temperature_range_high")
	if !ok1 || !ok2 || len(l) == 0 || len(h) == 0 {
		return 0, 0, false
	}
	a, e1 := strconv.Atoi(strings.TrimSpace(l[0]))
	b, e2 := strconv.Atoi(strings.TrimSpace(h[0]))
	return a, b, e1 == nil && e2 == nil
}

func (m *Manager) prepareTemp(params json.RawMessage) (*pending, map[string]any, error) {
	var in struct {
		Target     string `json:"target"`
		Celsius    *int   `json:"celsius"`
		FilamentID string `json:"filamentId"` // the tray_info_idx of the active or targeted slot, "" when unknown
	}
	if err := rpc.Decode(params, &in); err != nil {
		return nil, nil, err
	}
	if in.Celsius == nil {
		return nil, nil, bad("celsius is required")
	}
	var rng *commands.Range
	if in.Target == "nozzle" && in.FilamentID != "" && m.cfg.Library != nil {
		if lib, err := m.cfg.Library(); err == nil {
			if f := m.filamentIndex(lib)[in.FilamentID]; f != nil {
				if lo, hi, ok := intRange(f); ok {
					rng = &commands.Range{Lo: lo, Hi: hi}
				}
			}
		}
	}
	b, err := commands.CheckTemp(in.Target, *in.Celsius, rng)
	if err != nil {
		return nil, nil, rpc.Errf("out_of_bounds", "%v", err)
	}
	c := *in.Celsius
	t := in.Target
	p := &pending{kind: commands.Temp, build: func(seq string) (commands.Command, error) { return commands.SetTemp(seq, t, c, rng) }}
	return p, map[string]any{"target": t, "celsius": c, "bound": b}, nil
}

func (m *Manager) prepareSlot(params json.RawMessage) (*pending, map[string]any, error) {
	var in struct {
		Slot           *int   `json:"slot"`
		FilamentPreset string `json:"filamentPreset"`
		Color          string `json:"color"`
	}
	if err := rpc.Decode(params, &in); err != nil {
		return nil, nil, err
	}
	if in.Slot == nil || in.FilamentPreset == "" || len(in.FilamentPreset) > 200 {
		return nil, nil, bad("slot and filamentPreset are required")
	}
	if m.cfg.Library == nil {
		return nil, nil, rpc.Errf("no_studio_dir", "cannot read the Bambu Studio folder")
	}
	lib, err := m.cfg.Library()
	if err != nil {
		return nil, nil, rpc.Errf("no_studio_dir", "cannot read the Bambu Studio folder")
	}
	f, err := lib.Flatten(presets.Filament, in.FilamentPreset)
	if err != nil {
		return nil, nil, rpc.Errf("unknown_preset", "%v", err)
	}
	first := func(key string) string {
		if s, ok := f.Strings(key); ok && len(s) > 0 {
			return strings.TrimSpace(s[0])
		}
		return ""
	}
	lo, hi, ok := intRange(f)
	if !ok {
		return nil, nil, rpc.Errf("unknown_preset", "this filament preset has no nozzle temperature range")
	}
	color := in.Color
	if color == "" {
		color = strings.TrimPrefix(first("default_filament_colour"), "#")
	}
	if color == "" {
		color = "FFFFFFFF"
	}
	color = strings.TrimPrefix(color, "#")
	sp := commands.SlotParams{Global: *in.Slot, TrayInfoIdx: first("filament_id"), TrayType: first("filament_type"), Color: color, TempMin: lo, TempMax: hi}
	if _, err := commands.SetSlot("1", sp); err != nil { // validates everything now, not at Commit
		if errors.Is(err, commands.ErrBounds) {
			return nil, nil, rpc.Errf("out_of_bounds", "%v", err)
		}
		return nil, nil, bad("%v", err)
	}
	if err := m.checkLiveSlot(sp.Global); err != nil {
		return nil, nil, err
	}
	col, _ := commands.NormColor(color)
	sp.Color = col
	p := &pending{kind: commands.AMSSlot, build: func(seq string) (commands.Command, error) { return commands.SetSlot(seq, sp) }}
	return p, map[string]any{
		"slot": sp.Global, "filament": untrusted.Clean(f.Name, 120), "trayType": sp.TrayType, "trayInfoIdx": sp.TrayInfoIdx,
		"color": sp.Color, "tempMin": sp.TempMin, "tempMax": sp.TempMax,
	}, nil
}

// checkLiveSlot refuses a slot the live session does not show: its AMS unit must exist and hold that tray. The
// external spool (254) has no unit. Slot indexes of 128 and more (AMS HT) are refused by commands.SlotAddress.
func (m *Manager) checkLiveSlot(global int) error {
	if m.cfg.AMS == nil || global == 254 || global == -1 {
		return nil
	}
	units, ok := m.cfg.AMS()
	if !ok {
		return rpc.Errf("offline", "the printer is not connected: its AMS cannot be checked")
	}
	unit, tray := global/4, global%4
	for _, u := range units {
		if u.ID != unit {
			continue
		}
		for _, sl := range u.Slots {
			if sl.Local == tray {
				return nil
			}
		}
		break
	}
	return bad("slot %d is not in the printer's AMS", global)
}

var reUnsafe = regexp.MustCompile(`[^A-Za-z0-9 ._-]+`)

// subtaskName is what the printer's screen shows: letters, digits, space, dot, dash and underscore only.
func subtaskName(s string) string {
	s = strings.TrimSpace(reUnsafe.ReplaceAllString(untrusted.Clean(s, 60), "_"))
	if s == "" {
		return "bambu print"
	}
	return s
}
