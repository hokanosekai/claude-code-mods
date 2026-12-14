package main

import (
	"context"
	"encoding/json"
	"os"
	"sort"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/slicer"
)

func jobErr(err error) error {
	if e, ok := err.(*jobs.Error); ok {
		return rpc.Errf(e.Code, "%s", e.Message)
	}
	return err
}

// registerSlice wires slice.start and slice.status. emit receives the job events (progress and end).
// ctx is the helper's: when it ends, a running slicer is killed. The returned function waits for that to be done.
func registerSlice(ctx context.Context, s *rpc.Server, o options, scan func() (*presets.Library, error), emit func(jobs.Status)) (mgr *jobs.Manager, shutdown func()) {
	home, _ := os.UserHomeDir()
	mgr = jobs.New(jobs.Config{
		Ctx: ctx, DataDir: o.dataDir, Scan: scan, SlicerPath: o.slicerPath, Probe: slicer.DefaultProbe(home),
		Parent: o.parentEnv, Emit: emit,
		Log: func(msg string) {
			if s.Log != nil {
				s.Log(msg)
			}
		},
	})

	s.Handle("slice.start", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			Path      string   `json:"path"`
			Machine   string   `json:"machine"`
			Filaments []string `json:"filaments"`
			Process   string   `json:"process"`
			Plate     int      `json:"plate"`
			Overrides map[string]struct {
				Value  any    `json:"value"`
				Reason string `json:"reason"`
			} `json:"overrides"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		req := jobs.Request{Path: in.Path, Machine: in.Machine, Filaments: in.Filaments, Process: in.Process, Plate: in.Plate}
		keys := make([]string, 0, len(in.Overrides))
		for k := range in.Overrides {
			keys = append(keys, k)
		}
		sort.Strings(keys) // a stable order: the same request always yields the same job
		for _, k := range keys {
			v := in.Overrides[k]
			req.Overrides = append(req.Overrides, presets.Override{Key: k, Value: v.Value, Reason: v.Reason})
		}
		id, err := mgr.Start(req)
		if err != nil {
			return nil, jobErr(err)
		}
		return map[string]string{"jobId": id}, nil
	})

	s.Handle("slice.status", func(_ context.Context, p json.RawMessage) (any, error) {
		var in struct {
			JobID string `json:"jobId"`
		}
		if err := rpc.Decode(p, &in); err != nil {
			return nil, err
		}
		st, err := mgr.Status(in.JobID)
		if err != nil {
			return nil, jobErr(err)
		}
		return st, nil
	})
	return mgr, func() { mgr.Wait(10 * time.Second) }
}
