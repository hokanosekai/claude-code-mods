package presets

import "strings"

// Models maps the mod's model option to the printer_model Studio uses.
var Models = map[string]string{
	"P1S": "Bambu Lab P1S", "P1P": "Bambu Lab P1P", "X1C": "Bambu Lab X1 Carbon",
	"X1": "Bambu Lab X1", "A1": "Bambu Lab A1", "A1M": "Bambu Lab A1 mini",
}

// MachineName is the system machine preset for a model and a nozzle: "Bambu Lab P1S 0.4 nozzle".
func MachineName(model, nozzle string) (string, bool) {
	label, ok := Models[model]
	if !ok || nozzle == "" {
		return "", false
	}
	return label + " " + nozzle + " nozzle", true
}

type Item struct {
	Kind       Kind
	Name       string
	Origin     Origin
	Inherits   string
	Compatible bool
}

type Query struct {
	Kind    Kind   // "" lists every kind
	Text    string // case-insensitive substring of the name
	Model   string // mod option (P1S...), filters machines
	Nozzle  string // "0.4", filters machines
	Machine string // machine preset name, filters filaments and processes
}

// List returns the presets matching q, user ones first. A preset is listed with Compatible=false when it is
// for another machine, so a caller can show or hide it. Templates (own instantiation "false") are never listed.
// A compatible_printers_condition is not evaluated: such a preset reads as compatible.
func (l *Library) List(q Query) []Item {
	kinds := Kinds
	if q.Kind != "" {
		kinds = []Kind{q.Kind}
	}
	text := strings.ToLower(q.Text)
	var out []Item
	for _, k := range kinds {
		for _, p := range l.all(k) {
			if s, ok := str(p.Values["instantiation"]); ok && s == "false" {
				continue
			}
			if text != "" && !strings.Contains(strings.ToLower(p.Name), text) {
				continue
			}
			out = append(out, Item{Kind: k, Name: p.Name, Origin: p.Origin, Inherits: p.Inherits, Compatible: l.compatible(p, q)})
		}
	}
	return out
}

func (l *Library) compatible(p *Preset, q Query) bool {
	f, err := l.Flatten(p.Kind, p.Name)
	if err != nil {
		return false
	}
	if p.Kind == Machine {
		label, ok := Models[q.Model]
		if !ok {
			return true
		}
		model, _ := str(f.Values["printer_model"])
		variant, _ := str(f.Values["printer_variant"])
		return model == label && (q.Nozzle == "" || variant == q.Nozzle)
	}
	if q.Machine == "" {
		return true
	}
	list, ok := f.Strings("compatible_printers")
	if !ok || len(list) == 0 {
		return true
	}
	for _, m := range list {
		if m == q.Machine {
			return true
		}
	}
	return false
}
