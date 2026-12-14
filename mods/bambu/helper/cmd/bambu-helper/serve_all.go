package main

import (
	"context"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

// registerAll wires every RPC method. emit receives the slice job events. The returned function waits for a
// running slicer and a running print job to be stopped once ctx has ended: call it on the way out, after cancelling ctx.
func registerAll(ctx context.Context, s *rpc.Server, o options, emit func(any)) (shutdown func()) {
	scan := registerPresets(s, o)
	registerInspect(s)
	mgr, stopSlice := registerSlice(ctx, s, o, scan, func(st jobs.Status) { emit(st) })
	stopActions := registerActions(ctx, s, o, scan, mgr)
	return func() { stopActions(); stopSlice() }
}
