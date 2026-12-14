package presets

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

const maxDepth = 10

var (
	ErrNotFound = errors.New("preset not found")
	ErrCycle    = errors.New("inherits cycle")
	ErrDepth    = errors.New("inherits chain too deep")
)

// Flat is a preset with its whole inheritance chain applied.
type Flat struct {
	Kind   Kind
	Name   string
	Origin Origin
	Chain  []string                   // the preset first, its root last
	Values map[string]json.RawMessage // every effective key, `inherits` removed
	From   map[string]string          // key -> name of the preset that set the effective value
}

// Flatten applies root first, leaf last: a key set lower in the chain wins and replaces the whole value
// (arrays are not merged), as Studio does.
func (l *Library) Flatten(k Kind, name string) (*Flat, error) {
	var chain []*Preset
	seen := map[string]bool{}
	var prev *Preset
	for cur := name; cur != ""; {
		var p *Preset
		var ok bool
		if prev != nil && prev.Origin == User && prev.Name == cur {
			// A user preset that inherits its own name is a copy of the system preset of that name.
			p, ok = l.byOrigin[System][k][cur]
		} else {
			p, ok = l.Get(k, cur)
		}
		if !ok {
			return nil, fmt.Errorf("%w: %s %q", ErrNotFound, k, cur)
		}
		key := string(p.Origin) + "\x00" + cur
		if seen[key] {
			return nil, fmt.Errorf("%w at %q", ErrCycle, cur)
		}
		if len(chain) >= maxDepth {
			return nil, ErrDepth
		}
		seen[key] = true
		chain = append(chain, p)
		prev = p
		cur = p.Inherits
	}
	f := &Flat{Kind: k, Name: chain[0].Name, Origin: chain[0].Origin, Values: map[string]json.RawMessage{}, From: map[string]string{}}
	for i := len(chain) - 1; i >= 0; i-- {
		p := chain[i]
		// Machine G-codes of Studio 2.x live in `<name> template <key>.json`: they belong to this level, below
		// the keys the level sets itself.
		if k == Machine {
			for key, v := range l.templates[p.Origin][p.Name] {
				if _, own := p.Values[key]; !own {
					f.Values[key] = v
					f.From[key] = p.Name
				}
			}
		}
		for key, v := range p.Values {
			if key == "inherits" {
				continue
			}
			f.Values[key] = v
			f.From[key] = p.Name
		}
	}
	for _, p := range chain {
		f.Chain = append(f.Chain, p.Name)
	}
	return f, nil
}

// Strings reads an effective key as a string array. A bare string reads as a one-element array.
func (f *Flat) Strings(key string) ([]string, bool) {
	raw, ok := f.Values[key]
	if !ok {
		return nil, false
	}
	var arr []string
	if json.Unmarshal(raw, &arr) == nil {
		return arr, true
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return []string{s}, true
	}
	return nil, false
}

// SlicerJSON is the file the slicer CLI loads. The preset keeps its own name, `inherits` is gone, and `from`
// is "system": the CLI only accepts a process preset for a printer through the preset's compatible_printers
// list when it is a system one (a flattened "User" preset is refused as incompatible, checked on 02.08.04.57).
func (f *Flat) SlicerJSON() ([]byte, error) {
	out := make(map[string]json.RawMessage, len(f.Values)+3)
	for k, v := range f.Values {
		out[k] = v
	}
	set := func(k, v string) { out[k], _ = json.Marshal(v) }
	set("name", f.Name)
	set("from", "system")
	set("instantiation", "true")
	return json.MarshalIndent(out, "", "  ")
}

// Entry is one effective key for display.
type Entry struct {
	Key   string
	Value string // compact JSON text, cut at maxValue
	From  string
}

const maxValue = 200

// Display lists the effective keys sorted. Long values (G-code templates) are shortened.
func (f *Flat) Display() []Entry {
	keys := make([]string, 0, len(f.Values))
	for k := range f.Values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]Entry, 0, len(keys))
	for _, k := range keys {
		var v any
		text := string(f.Values[k])
		if json.Unmarshal(f.Values[k], &v) == nil {
			if s, ok := v.(string); ok {
				text = s
			} else if b, err := json.Marshal(v); err == nil {
				text = string(b)
			}
		}
		if r := []rune(text); len(r) > maxValue {
			text = string(r[:maxValue-1]) + "…"
		}
		out = append(out, Entry{Key: k, Value: text, From: f.From[k]})
	}
	return out
}
