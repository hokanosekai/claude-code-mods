package main

import (
	"context"
	"encoding/json"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/actions"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
)

// registerActions wires the write path: action.prepare, action.commit, action.cancel, plus print.stage and
// print.preview that feed it. Nothing here publishes by itself: only action.commit, with the token of a prepared action.
func registerActions(ctx context.Context, s *rpc.Server, o options, scan func() (*presets.Library, error), mgr *jobs.Manager) (shutdown func()) {
	gw := o.gateway
	if gw == nil {
		gw = bridge.NewGateway() // never attached: every send reads as "not connected"
	}
	up := o.upload
	if up == nil {
		up = noUpload
	}
	m := actions.New(actions.Config{
		Ctx: ctx, Sender: gw, Slices: mgr, Library: scan, Upload: up, AMS: gw.AMS,
		Emit: func(e actions.PrintEvent) {
			if o.onPrint != nil {
				o.onPrint(e)
			}
		},
		Log: func(msg string) {
			if s.Log != nil {
				s.Log(msg)
			}
		},
	})

	s.Handle("action.prepare", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			Kind   string          `json:"kind"`
			Params json.RawMessage `json:"params"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		return m.Prepare(in.Kind, in.Params)
	})
	s.Handle("action.commit", func(c context.Context, p json.RawMessage) (any, error) {
		var in struct {
			Token string `json:"token"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		return m.Commit(c, in.Token)
	})
	s.Handle("action.cancel", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			Token string `json:"token"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		m.Cancel(in.Token)
		return map[string]bool{"cancelled": true}, nil
	})
	s.Handle("print.stage", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct{ Path string }
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		sl, err := mgr.Stage(in.Path)
		if err != nil {
			return nil, jobErr(err)
		}
		return map[string]any{"sliceId": sl.ID, "sha256": sl.SHA256, "external": true}, nil
	})
	s.Handle("print.preview", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			SliceID string `json:"sliceId"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		sl, ok := mgr.Slice(in.SliceID)
		if !ok {
			return nil, rpc.Errf("unknown_slice", "no such slice: the registry is lost when the helper restarts")
		}
		if sl.GenericStart {
			return nil, rpc.Errf("start_gcode_generic", "the G-code does not start with the printer's start G-code (no filament load): slice again")
		}
		insp, err := threemf.InspectFile(sl.Path, threemf.DefaultLimits)
		if err != nil {
			return nil, rpc.Errf("source_refused", "%s", safefile.Reason(err, sl.Path))
		}
		return map[string]any{"sliceId": sl.ID, "sha256": sl.SHA256, "external": sl.External, "inspect": insp}, nil
	})
	return func() { m.Wait(10 * time.Second) }
}
