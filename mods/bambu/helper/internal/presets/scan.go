// Package presets reads Bambu Studio's preset folders (read only), resolves `inherits` chains and
// flattens a preset into the full key set the slicer CLI needs.
package presets

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
)

type Kind string

const (
	Machine  Kind = "machine"
	Filament Kind = "filament"
	Process  Kind = "process"
)

var Kinds = []Kind{Machine, Filament, Process}

func ParseKind(s string) (Kind, bool) {
	for _, k := range Kinds {
		if string(k) == s {
			return k, true
		}
	}
	return "", false
}

type Origin string

const (
	System Origin = "system"
	User   Origin = "user"
)

// Preset is one JSON file as Studio wrote it: only the keys it sets itself.
type Preset struct {
	Kind     Kind
	Name     string
	Origin   Origin
	Inherits string
	Values   map[string]json.RawMessage
}

type Limits struct {
	MaxFile  int64 // bytes per preset file
	MaxFiles int   // files read in total
}

var DefaultLimits = Limits{MaxFile: 1 << 20, MaxFiles: 20000}

// Library holds every preset found. Paths never leave this package: only names are exposed.
type Library struct {
	byOrigin map[Origin]map[Kind]map[string]*Preset
	// templates holds the machine G-code templates of Studio 2.x: preset name -> key -> value.
	templates map[Origin]map[string]map[string]json.RawMessage
	Version   string // version of the BBL vendor bundle, "" when unknown
	Skipped   int    // files ignored: unreadable, too big, links, not JSON objects
}

// Scan reads <dir>/system/<vendor>/{machine,filament,process}/*.json and
// <dir>/user/<id>/{machine,filament,process}/*.json. It only reads. Links are skipped.
func Scan(dir string, lim Limits) (*Library, error) {
	if _, err := os.Stat(dir); err != nil {
		return nil, err
	}
	l := &Library{
		byOrigin:  map[Origin]map[Kind]map[string]*Preset{System: {}, User: {}},
		templates: map[Origin]map[string]map[string]json.RawMessage{System: {}, User: {}},
	}
	for _, o := range []Origin{System, User} {
		for _, k := range Kinds {
			l.byOrigin[o][k] = map[string]*Preset{}
		}
	}
	budget := lim.MaxFiles
	for _, root := range []struct {
		origin Origin
		base   string
	}{{System, filepath.Join(dir, "system")}, {User, filepath.Join(dir, "user")}} {
		for _, sub := range subdirs(root.base) {
			for _, k := range Kinds {
				l.readDir(filepath.Join(root.base, sub, string(k)), root.origin, k, lim, &budget)
			}
		}
	}
	if b, err := readBounded(filepath.Join(dir, "system", "BBL.json"), lim.MaxFile); err == nil {
		var v struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(b, &v) == nil {
			l.Version = v.Version
		}
	}
	return l, nil
}

func subdirs(base string) []string {
	es, err := os.ReadDir(base)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range es {
		if e.Type().IsDir() { // a link reports ModeSymlink, not dir: skipped
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}

func (l *Library) readDir(dir string, o Origin, k Kind, lim Limits, budget *int) {
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() { // a linked kind directory is not followed
		return
	}
	es, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range es {
		if !strings.HasSuffix(e.Name(), ".json") { // .info files hold account ids: never read
			continue
		}
		if *budget <= 0 {
			l.Skipped++
			continue
		}
		*budget--
		path := filepath.Join(dir, e.Name())
		if k == Machine && strings.Contains(e.Name(), templateSep) {
			if !l.readTemplate(path, o, lim) {
				l.Skipped++
			}
			continue
		}
		p := l.readFile(path, o, k, lim)
		if p == nil {
			l.Skipped++
			continue
		}
		if _, dup := l.byOrigin[o][k][p.Name]; !dup {
			l.byOrigin[o][k][p.Name] = p
		}
	}
}

func (l *Library) readFile(path string, o Origin, k Kind, lim Limits) *Preset {
	b, err := readBounded(path, lim.MaxFile)
	if err != nil {
		return nil
	}
	var vals map[string]json.RawMessage
	if json.Unmarshal(b, &vals) != nil || vals == nil {
		return nil
	}
	p := &Preset{Kind: k, Origin: o, Values: vals, Name: strings.TrimSuffix(filepath.Base(path), ".json")}
	if s, ok := str(vals["name"]); ok && s != "" {
		p.Name = s
	}
	p.Inherits, _ = str(vals["inherits"])
	return p
}

const templateSep = " template "

// readTemplate reads `<preset> template <key>.json`: Studio 2.x keeps machine G-codes in such files, next to the
// preset. It is kept only when its JSON name equals the file name (without .json) and its payload carries <key>;
// `name` and `instantiation` are not merged. Templates are never presets. Returns false when it was refused.
func (l *Library) readTemplate(path string, o Origin, lim Limits) bool {
	b, err := readBounded(path, lim.MaxFile)
	if err != nil {
		return false
	}
	var vals map[string]json.RawMessage
	if json.Unmarshal(b, &vals) != nil || vals == nil {
		return false
	}
	name, _ := str(vals["name"])
	if name == "" || name+".json" != filepath.Base(path) {
		return false
	}
	i := strings.LastIndex(name, templateSep)
	base, key := name[:i], name[i+len(templateSep):]
	if base == "" || key == "" || key == "name" || key == "instantiation" || key == "inherits" {
		return false
	}
	v, ok := vals[key]
	if !ok {
		return false
	}
	if l.templates[o][base] == nil {
		l.templates[o][base] = map[string]json.RawMessage{}
	}
	l.templates[o][base][key] = v
	return true
}

func str(raw json.RawMessage) (string, bool) {
	var s string
	if raw == nil || json.Unmarshal(raw, &s) != nil {
		return "", false
	}
	return s, true
}

// Get finds a preset by exact name: user presets first, then system ones.
func (l *Library) Get(k Kind, name string) (*Preset, bool) {
	for _, o := range []Origin{User, System} {
		if p, ok := l.byOrigin[o][k][name]; ok {
			return p, true
		}
	}
	return nil, false
}

// all returns every preset of a kind, user ones first, each group sorted by name.
func (l *Library) all(k Kind) []*Preset {
	var out []*Preset
	for _, o := range []Origin{User, System} {
		var group []*Preset
		for _, p := range l.byOrigin[o][k] {
			group = append(group, p)
		}
		sort.Slice(group, func(i, j int) bool { return group[i].Name < group[j].Name })
		out = append(out, group...)
	}
	return out
}

// readBounded reads a regular file (never a link) of at most max bytes: opened without following, then read
// through a limit, so a file that grows between the check and the read is refused too.
func readBounded(path string, max int64) ([]byte, error) {
	f, _, err := safefile.OpenRegular(path, max)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, safefile.ErrTooLarge
	}
	return b, nil
}
