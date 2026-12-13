package main

import (
	"context"
	"io"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
)

// The helper stops when its stdin closes: serveStdin must cancel the context once Serve returns.
func TestServeStdinCancelsAtEOF(t *testing.T) {
	pr, pw := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go serveStdin(ctx, pr, rpc.NewServer(rpc.New(io.Discard, nil)), cancel)
	select {
	case <-ctx.Done():
		t.Fatal("cancelled before EOF")
	case <-time.After(100 * time.Millisecond):
	}
	pw.Close()
	select {
	case <-ctx.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("stdin EOF did not cancel the helper")
	}
}
