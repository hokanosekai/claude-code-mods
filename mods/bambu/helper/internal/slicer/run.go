package slicer

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

// capped keeps the first max bytes written to it and swallows the rest.
type capped struct {
	mu  sync.Mutex
	buf bytes.Buffer
	max int
}

func (c *capped) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if room := c.max - c.buf.Len(); room > 0 {
		c.buf.Write(p[:min(room, len(p))])
	}
	return len(p), nil
}

func (c *capped) lastLine() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(c.buf.String()), "\n")
	return untrusted.Clean(lines[len(lines)-1], 200)
}

// Run starts the slicer for p and waits for it. The environment is MinimalEnv(parent), the process leads its own
// group (killed whole on cancel), and its output is kept to a few kilobytes. progress, when not nil, gets the
// percentage and phase the CLI reports on its --pipe. The CLI's own verdict is in the returned Result (Code != 0
// is a slicing failure, not a Go error); an error here means the run itself failed or was cancelled.
func Run(ctx context.Context, b Binary, p Plan, parent []string, progress func(int, string)) (*Result, error) {
	for _, d := range []string{filepath.Join(p.Dir, "home"), p.DataDir, p.OutDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	stop := func() {}
	if progress != nil && p.Pipe != "" {
		if err := mkfifo(p.Pipe); err == nil {
			stop = readProgress(p.Pipe, progress)
		} else {
			p.Pipe = "" // no FIFO here (Windows): the run goes on without progress
		}
	} else {
		p.Pipe = ""
	}
	argv := b.Argv(p)
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = p.Dir
	cmd.Env = MinimalEnv(parent, filepath.Join(p.Dir, "home"))
	out, errw := &capped{max: 32 << 10}, &capped{max: 32 << 10}
	cmd.Stdout, cmd.Stderr = out, errw
	setGroup(cmd)
	cmd.Cancel = func() error { return killGroup(cmd) }
	cmd.WaitDelay = 5 * time.Second
	waitErr := cmd.Run()
	stop()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	res, rerr := ReadResult(filepath.Join(p.OutDir, "result.json"))
	if rerr != nil {
		tail := errw.lastLine()
		if tail == "" {
			tail = out.lastLine()
		}
		return nil, fmt.Errorf("slicer ended (%v) without a result: %s", waitErr, tail)
	}
	return res, nil
}

// readProgress reads the CLI's progress lines from the FIFO until the CLI closes it or stop is called.
func readProgress(path string, cb func(int, string)) (stop func()) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		f, err := os.OpenFile(path, os.O_RDONLY, 0) // blocks until the CLI opens its end, or stop does
		if err != nil {
			return
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 4096), 64<<10)
		for sc.Scan() {
			var m struct {
				Message string `json:"message"`
				Percent int    `json:"total_percent"`
			}
			if json.Unmarshal(sc.Bytes(), &m) == nil {
				cb(max(0, min(100, m.Percent)), untrusted.Clean(m.Message, 80))
			}
		}
	}()
	return func() {
		unblock(path)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		os.Remove(path)
	}
}
