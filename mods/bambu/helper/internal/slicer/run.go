package slicer

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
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
	// A panic in the progress callback must not take the helper down nor leave the slicer running: it cancels the run.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := func() {}
	if progress != nil && p.Pipe != "" {
		safe := func(pct int, msg string) {
			defer func() {
				if recover() != nil {
					cancel()
				}
			}()
			progress(pct, msg)
		}
		if err := mkfifo(p.Pipe); err != nil {
			p.Pipe = "" // no FIFO here (Windows): the run goes on without progress
		} else if s, err := readProgress(p.Pipe, safe); err != nil {
			os.Remove(p.Pipe)
			p.Pipe = ""
		} else {
			stop = s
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
		why := "no result.json"
		if !errors.Is(rerr, fs.ErrNotExist) {
			why = untrusted.Clean(rerr.Error(), 200) // a result file that is there but refused: say why
		}
		exit := "exit 0"
		if waitErr != nil {
			exit = waitErr.Error()
		}
		return nil, fmt.Errorf("slicer ended (%s) without a usable result (%s): %s", exit, why, tail)
	}
	return res, nil
}

// readProgress reads the CLI's progress lines from the FIFO. The FIFO is opened here, before the slicer starts,
// for reading and writing without blocking: the reader can never wait in open() for a writer that does not come,
// and the CLI's own open never fails. stop drains what is left for a moment, then closes the FIFO and removes it.
func readProgress(path string, cb func(int, string)) (stop func(), err error) {
	f, err := openFIFO(path)
	if err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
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
		f.SetReadDeadline(time.Now().Add(200 * time.Millisecond)) // the writer is gone: read what is queued, then stop
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		f.Close()
		os.Remove(path)
	}, nil
}
