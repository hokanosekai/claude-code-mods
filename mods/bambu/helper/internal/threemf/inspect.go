package threemf

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

const (
	maxField   = 120
	maxPlates  = 64
	maxItems   = 64
	maxObjects = 50 // objects listed per plate
	maxName    = 80 // code points of an object or plate name
	// byteBudget bounds the object and plate names of one result: json escapes "<" as 6 bytes, and the whole
	// reply line must stay under rpc.MaxReply.
	byteBudget = 100 << 10
)

type Plate struct {
	Index         int      `json:"index"`
	Name          string   `json:"name"`
	Objects       []string `json:"objects"`
	Sliced        bool     `json:"sliced"`
	PredictionSec *int     `json:"predictionSec"`
	WeightG       *float64 `json:"weightG"`
}

type Filament struct {
	ID    int      `json:"id"` // 1-based, the index ams_mapping is built on
	Type  string   `json:"type"`
	Color string   `json:"color"` // "#RRGGBB" or ""
	UsedG *float64 `json:"usedG"`
	UsedM *float64 `json:"usedM"`
}

type Inspect struct {
	Title       string     `json:"title"`
	Designer    string     `json:"designer"`
	Application string     `json:"application"`
	Sliced      bool       `json:"sliced"` // every plate has its G-code
	Plates      []Plate    `json:"plates"`
	Filaments   []Filament `json:"filaments"`
	Model       string     `json:"model"`  // printer_model of the project
	Nozzle      string     `json:"nozzle"` // nozzle diameter of the project
	Warnings    []string   `json:"warnings"`
	Truncated   bool       `json:"truncated"` // some object names were left out to keep the reply small
}

type kv struct {
	Key   string `xml:"key,attr"`
	Value string `xml:"value,attr"`
}

func meta(list []kv, key string) string {
	for _, m := range list {
		if m.Key == key {
			return m.Value
		}
	}
	return ""
}

type modelSettings struct {
	Objects []struct {
		ID   string `xml:"id,attr"`
		Meta []kv   `xml:"metadata"`
	} `xml:"object"`
	Plates []struct {
		Meta      []kv `xml:"metadata"`
		Instances []struct {
			Meta []kv `xml:"metadata"`
		} `xml:"model_instance"`
	} `xml:"plate"`
}

type sliceInfo struct {
	Plates []struct {
		Meta      []kv `xml:"metadata"`
		Filaments []struct {
			ID    string `xml:"id,attr"`
			Type  string `xml:"type,attr"`
			Color string `xml:"color,attr"`
			UsedM string `xml:"used_m,attr"`
			UsedG string `xml:"used_g,attr"`
		} `xml:"filament"`
	} `xml:"plate"`
}

var colorRe = regexp.MustCompile(`^#?[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$`)

func color(s string) string {
	if !colorRe.MatchString(s) {
		return ""
	}
	return "#" + strings.ToUpper(strings.TrimPrefix(s, "#")[:6])
}

func fnum(s string) *float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	// NaN passes both comparisons and json.Marshal fails on it: reject it and the infinities first.
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1e9 {
		return nil
	}
	return &v
}

// InspectFile opens a 3MF and reads its metadata. Every string that ends up in the result is cleaned and bounded;
// the free-text description of the model is never read.
func InspectFile(path string, lim Limits) (*Inspect, error) {
	a, err := Open(path, lim)
	if err != nil {
		return nil, err
	}
	defer a.Close()
	return inspect(a)
}

func inspect(a *Archive) (*Inspect, error) {
	out := &Inspect{Plates: []Plate{}, Filaments: []Filament{}, Warnings: []string{}}
	warn := func(s string) { out.Warnings = append(out.Warnings, s) }

	if b, err := a.Read("3D/3dmodel.model", a.lim.MaxMeta); err == nil {
		readModelMeta(b, out)
	} else {
		warn("no 3D/3dmodel.model")
	}

	var proj struct {
		Types   []string `json:"filament_type"`
		Colours []string `json:"filament_colour"`
		Model   string   `json:"printer_model"`
		Nozzle  []string `json:"nozzle_diameter"`
	}
	if b, err := a.Read("Metadata/project_settings.config", a.lim.MaxMeta); err == nil {
		if json.Unmarshal(b, &proj) != nil {
			warn("project_settings.config is not valid JSON")
		}
	} else if a.Has("Metadata/project_settings.config") {
		warn("project_settings.config could not be read")
	}
	out.Model = untrusted.Clean(proj.Model, maxField)
	if len(proj.Nozzle) > 0 {
		out.Nozzle = untrusted.Clean(proj.Nozzle[0], 16)
	}

	var ms modelSettings
	if b, err := a.Read("Metadata/model_settings.config", a.lim.MaxMeta); err != nil {
		warn("no Metadata/model_settings.config: not saved by Bambu Studio, plates unknown")
	} else if err := xml.Unmarshal(b, &ms); err != nil {
		warn("model_settings.config is not valid XML")
	}
	objName := map[string]string{}
	objExtruder := map[string]string{}
	for _, o := range ms.Objects {
		objName[o.ID] = untrusted.Clean(meta(o.Meta, "name"), maxName)
		objExtruder[o.ID] = meta(o.Meta, "extruder")
	}
	budget := byteBudget
	usedObj := map[int]bool{}
	usedSlice := map[int]bool{}
	for i, p := range ms.Plates {
		if i >= maxPlates {
			warn("more than 64 plates, the rest is ignored")
			break
		}
		idx, err := strconv.Atoi(meta(p.Meta, "plater_id"))
		if err != nil || idx < 1 || idx > 9999 {
			idx = i + 1
		}
		pl := Plate{Index: idx, Name: untrusted.Clean(meta(p.Meta, "plater_name"), maxName), Objects: []string{}, Sliced: a.Has(fmt.Sprintf("Metadata/plate_%d.gcode", idx))}
		for _, in := range p.Instances {
			id := meta(in.Meta, "object_id")
			if n := objName[id]; len(pl.Objects) < maxObjects && budget >= len(n) {
				pl.Objects = append(pl.Objects, n)
				budget -= len(n)
			} else {
				out.Truncated = true
			}
			e, err := strconv.Atoi(objExtruder[id])
			if err != nil || e < 1 {
				e = 1
			}
			if e <= maxItems { // an absurd extruder number is dropped, not turned into a huge filament list
				usedObj[e] = true
			}
		}
		budget -= len(pl.Name)
		out.Plates = append(out.Plates, pl)
	}
	if out.Truncated {
		warn("object names were cut to keep the reply small")
	}

	var si sliceInfo
	b, err := a.Read("Metadata/slice_info.config", a.lim.MaxMeta)
	if err != nil && a.Has("Metadata/slice_info.config") {
		warn("slice_info.config could not be read")
	} else if err == nil && xml.Unmarshal(b, &si) != nil {
		si = sliceInfo{}
		warn("slice_info.config is not valid XML")
	}
	if err == nil {
		for _, sp := range si.Plates {
			idx, _ := strconv.Atoi(meta(sp.Meta, "index"))
			for i := range out.Plates {
				if out.Plates[i].Index == idx {
					if v := fnum(meta(sp.Meta, "prediction")); v != nil {
						s := int(*v)
						out.Plates[i].PredictionSec = &s
					}
					out.Plates[i].WeightG = fnum(meta(sp.Meta, "weight"))
				}
			}
			for _, f := range sp.Filaments {
				if id, err := strconv.Atoi(f.ID); err == nil && id >= 1 && id <= maxItems {
					usedSlice[id] = true
				}
			}
		}
	}
	grams := map[int]*Filament{}
	for _, sp := range si.Plates {
		for _, f := range sp.Filaments {
			id, err := strconv.Atoi(f.ID)
			if err != nil || id < 1 || id > maxItems {
				continue
			}
			g := grams[id]
			if g == nil {
				g = &Filament{ID: id}
				grams[id] = g
			}
			g.Type, g.Color = untrusted.Clean(f.Type, 32), color(f.Color)
			if v := fnum(f.UsedG); v != nil {
				t := *v
				if g.UsedG != nil {
					t += *g.UsedG
				}
				g.UsedG = &t
			}
			if v := fnum(f.UsedM); v != nil {
				t := *v
				if g.UsedM != nil {
					t += *g.UsedM
				}
				g.UsedM = &t
			}
		}
	}
	used := usedObj
	if len(usedSlice) > 0 {
		used = usedSlice // a sliced project lists what the G-code really uses
	}
	ids := make([]int, 0, len(used))
	for id := range used {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	for _, id := range ids {
		f := Filament{ID: id}
		if g := grams[id]; g != nil {
			f = *g
		}
		if f.Type == "" && id <= len(proj.Types) {
			f.Type = untrusted.Clean(proj.Types[id-1], 32)
		}
		if f.Color == "" && id <= len(proj.Colours) {
			f.Color = color(proj.Colours[id-1])
		}
		out.Filaments = append(out.Filaments, f)
	}
	out.Sliced = len(out.Plates) > 0
	for _, p := range out.Plates {
		out.Sliced = out.Sliced && p.Sliced
	}
	return out, nil
}

// readModelMeta reads the three allowed <metadata> values of the model header and stops at <resources>,
// so a model that carries its whole geometry is never parsed.
func readModelMeta(b []byte, out *Inspect) {
	d := xml.NewDecoder(bytes.NewReader(b))
	for {
		tok, err := d.Token()
		if err != nil {
			return
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		if se.Name.Local == "resources" || se.Name.Local == "build" {
			return
		}
		if se.Name.Local != "metadata" {
			continue
		}
		var name string
		for _, at := range se.Attr {
			if at.Name.Local == "name" {
				name = at.Value
			}
		}
		var text strings.Builder
		for {
			t, err := d.Token()
			if err != nil {
				return
			}
			if cd, ok := t.(xml.CharData); ok && text.Len() < 4096 {
				text.Write(cd)
			}
			if _, ok := t.(xml.EndElement); ok {
				break
			}
		}
		switch name {
		case "Title":
			out.Title = untrusted.Clean(text.String(), maxField)
		case "Designer":
			out.Designer = untrusted.Clean(text.String(), maxField)
		case "Application":
			out.Application = untrusted.Clean(text.String(), maxField)
		}
	}
}
