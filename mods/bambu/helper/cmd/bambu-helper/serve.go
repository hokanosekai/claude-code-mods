package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/actions"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

// Caps on what one reply carries. Names and values come from files on disk: they are cleaned and bounded here,
// and the mod cleans and frames them again.
const (
	maxItems   = 200
	maxEntries = 500
)

type options struct {
	studioDir  string
	slicerPath string
	nozzle     string
	dataDir    string
	model      string
	parentEnv  []string
	gateway    *bridge.Gateway          // set by run when a printer is configured
	upload     actions.Uploader         // FTPS to the printer; nil without a printer
	onPrint    func(actions.PrintEvent) // print job progress, sent to the mod
}

func optionsFromEnv(c config) options {
	return options{
		studioDir:  strings.TrimSpace(os.Getenv("BAMBU_STUDIO_DIR")),
		slicerPath: strings.TrimSpace(os.Getenv("BAMBU_SLICER_PATH")),
		nozzle:     strings.TrimSpace(os.Getenv("BAMBU_NOZZLE")),
		dataDir:    strings.TrimSpace(os.Getenv("BAMBU_DATA_DIR")),
		model:      c.model,
		parentEnv:  os.Environ(),
	}
}

// defaultStudioDir is where Bambu Studio keeps its settings on this platform, used when no option is set.
func defaultStudioDir(home, goos string) string {
	switch goos {
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "BambuStudio")
	case "windows":
		return filepath.Join(home, "AppData", "Roaming", "BambuStudio")
	}
	return filepath.Join(home, ".config", "BambuStudio")
}

func bad(format string, a ...any) error { return rpc.Errf("bad_params", format, a...) }

func decode(p json.RawMessage, v any) error {
	if len(p) == 0 {
		p = json.RawMessage("{}")
	}
	if err := json.Unmarshal(p, v); err != nil {
		return bad("parameters are not valid for this method")
	}
	return nil
}

// registerPresets wires presets.list and presets.detail and returns the Studio scan the other methods share.
func registerPresets(s *rpc.Server, o options) func() (*presets.Library, error) {
	studio := o.studioDir
	if studio == "" {
		home, _ := os.UserHomeDir()
		studio = defaultStudioDir(home, osName())
	}
	scan := func() (*presets.Library, error) { return presets.Scan(studio, presets.DefaultLimits) }

	s.Handle("presets.list", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			Kind    string `json:"kind"`
			Text    string `json:"text"`
			Machine string `json:"machine"`
			All     bool   `json:"all"`
		}
		if err := decode(p, &in); err != nil {
			return nil, err
		}
		q := presets.Query{Text: in.Text, Machine: in.Machine, Model: o.model, Nozzle: o.nozzle}
		if in.Kind != "" {
			k, ok := presets.ParseKind(in.Kind)
			if !ok {
				return nil, bad("kind is machine, filament or process")
			}
			q.Kind = k
		}
		lib, err := scan()
		if err != nil {
			return nil, rpc.Errf("no_studio_dir", "cannot read the Bambu Studio folder")
		}
		type item struct {
			Kind       string `json:"kind"`
			Name       string `json:"name"`
			Origin     string `json:"origin"`
			Inherits   string `json:"inherits"`
			Compatible bool   `json:"compatible"`
		}
		out := []item{}
		total := 0
		for _, it := range lib.List(q) {
			if !it.Compatible && !in.All {
				continue
			}
			total++
			if len(out) < maxItems {
				out = append(out, item{string(it.Kind), untrusted.Clean(it.Name, 120), string(it.Origin), untrusted.Clean(it.Inherits, 120), it.Compatible})
			}
		}
		return map[string]any{"items": out, "total": total, "truncated": total > len(out)}, nil
	})

	s.Handle("presets.detail", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct{ Kind, Name string }
		if err := decode(p, &in); err != nil {
			return nil, err
		}
		k, ok := presets.ParseKind(in.Kind)
		if !ok || in.Name == "" || len(in.Name) > 200 {
			return nil, bad("kind and name are required")
		}
		lib, err := scan()
		if err != nil {
			return nil, rpc.Errf("no_studio_dir", "cannot read the Bambu Studio folder")
		}
		f, err := lib.Flatten(k, in.Name)
		if errors.Is(err, presets.ErrNotFound) {
			// The list shows names cleaned of control characters: accept that form back.
			for _, it := range lib.List(presets.Query{Kind: k}) {
				if untrusted.Clean(it.Name, 120) == in.Name {
					f, err = lib.Flatten(k, it.Name)
					break
				}
			}
		}
		if err != nil {
			return nil, rpc.Errf("unknown_preset", "%v", err)
		}
		type entry struct {
			Key   string `json:"key"`
			Value string `json:"value"`
			From  string `json:"from"`
		}
		ents := []entry{}
		all := f.Display()
		for _, e := range all {
			if len(ents) >= maxEntries {
				break
			}
			ents = append(ents, entry{untrusted.Clean(e.Key, 80), untrusted.Clean(e.Value, 200), untrusted.Clean(e.From, 120)})
		}
		chain := []string{}
		for _, c := range f.Chain {
			chain = append(chain, untrusted.Clean(c, 120))
		}
		return map[string]any{"kind": string(f.Kind), "name": untrusted.Clean(f.Name, 120), "origin": string(f.Origin),
			"chain": chain, "entries": ents, "truncated": len(all) > len(ents), "allowedOverrides": presets.AllowedKeys()}, nil
	})
	return scan
}
