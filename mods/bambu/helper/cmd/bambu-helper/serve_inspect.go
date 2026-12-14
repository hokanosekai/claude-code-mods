package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/mesh"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
)

// registerInspect wires the two methods that read a model file without slicing it.
func registerInspect(s *rpc.Server) {
	s.Handle("inspect", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct{ Path string }
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		if !filepath.IsAbs(in.Path) || strings.ToLower(filepath.Ext(in.Path)) != ".3mf" {
			return nil, bad("path must be absolute and end in .3mf")
		}
		r, err := threemf.InspectFile(in.Path, threemf.DefaultLimits)
		if err != nil {
			return nil, rpc.Errf("source_refused", "%s", safefile.Reason(err, in.Path))
		}
		return r, nil
	})

	s.Handle("analyze", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct{ Path string }
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		ext := strings.ToLower(filepath.Ext(in.Path))
		if !filepath.IsAbs(in.Path) || (ext != ".stl" && ext != ".obj") {
			return nil, bad("path must be absolute and end in .stl or .obj (use inspect for a 3MF)")
		}
		st, err := mesh.Analyze(in.Path, mesh.DefaultLimits)
		if err != nil {
			return nil, rpc.Errf("source_refused", "%s", safefile.Reason(err, in.Path))
		}
		return st, nil
	})
}
