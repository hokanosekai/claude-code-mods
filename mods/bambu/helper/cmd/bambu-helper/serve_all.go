package main

import (
	"context"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

// registerAll wires every RPC method. emit receives the slice job events. The returned function waits for a
// running slicer to be killed once ctx has ended: call it on the way out, after cancelling ctx.
func registerAll(_ context.Context, s *rpc.Server, o options, _ func(any)) (shutdown func()) {
	registerPresets(s, o)
	registerInspect(s)
	return func() {}
}
