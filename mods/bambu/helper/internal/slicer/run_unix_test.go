//go:build !windows

package slicer

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func readPid(t *testing.T, path string) int {
	t.Helper()
	for i := 0; i < 250; i++ {
		if b, err := os.ReadFile(path); err == nil {
			if n, _ := strconv.Atoi(strings.TrimSpace(string(b))); n > 0 {
				return n
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("%s never written", path)
	return 0
}

func waitDead(t *testing.T, pid int) {
	t.Helper()
	for i := 0; i < 250; i++ {
		if err := syscall.Kill(pid, 0); err != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("process %d is still alive", pid)
}

func TestRunCancelKillsTheWholeGroup(t *testing.T) {
	b, p, d := plan(t, "hang")
	ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := Run(ctx, b, p, []string{"PATH=/usr/bin:/bin"}, func(int, string) {})
	if err == nil || ctx.Err() == nil {
		t.Fatalf("a timeout must be an error: %v", err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("the group was not killed: %v", time.Since(start))
	}
	waitDead(t, readPid(t, filepath.Join(d, "out", "child.pid")))
	waitDead(t, readPid(t, filepath.Join(d, "out", "pid.txt")))
}

func script(t *testing.T, body string) (Binary, Plan, string) {
	t.Helper()
	b, p, d := plan(t, "x")
	sh := filepath.Join(t.TempDir(), "s.sh")
	if err := os.WriteFile(sh, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	b.Path = sh
	return b, p, d
}

// A result.json the parser refuses must say why: the reason is part of the message.
func TestRunKeepsTheReasonWhenResultJSONIsUnreadable(t *testing.T) {
	b, p, _ := script(t, "mkdir -p out\nprintf '{\"return_code\":0,\"sliced_plates\":[{\"id\":1,\"total_predication\":1e400}]}' > out/result.json\n")
	_, err := Run(context.Background(), b, p, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "result.json") || strings.HasSuffix(strings.TrimSpace(err.Error()), "without a result:") {
		t.Fatalf("the parse failure must reach the message: %v", err)
	}
}

func TestRunRefusesASymlinkedResult(t *testing.T) {
	other := filepath.Join(t.TempDir(), "elsewhere.json")
	os.WriteFile(other, []byte(`{"return_code":0,"error_string":"Success.","sliced_plates":[]}`), 0o600)
	b, p, _ := script(t, "mkdir -p out\nln -s '"+other+"' out/result.json\n")
	res, err := Run(context.Background(), b, p, nil, nil)
	if err == nil || res != nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Fatalf("a linked result.json must be refused: %v %v", res, err)
	}
}

// If the run is over before the reader opened the FIFO, nothing may stay blocked on it.
func TestProgressReaderNeverBlocksOnAnUnopenedFIFO(t *testing.T) {
	before := runtime.NumGoroutine()
	for i := 0; i < 5; i++ {
		fifo := filepath.Join(t.TempDir(), "progress")
		if err := mkfifo(fifo); err != nil {
			t.Fatal(err)
		}
		stop, err := readProgress(fifo, func(int, string) {})
		if err != nil {
			t.Fatal(err)
		}
		t0 := time.Now()
		stop()
		if time.Since(t0) > time.Second {
			t.Fatalf("stop took %s: the reader was stuck in open()", time.Since(t0))
		}
	}
	for i := 0; i < 100 && runtime.NumGoroutine() > before; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if n := runtime.NumGoroutine(); n > before {
		t.Fatalf("%d goroutines left behind", n-before)
	}
}

// A panic in the progress callback must not crash the helper nor leave the slicer running.
func TestRunPanickingProgressCallbackKillsTheSlicer(t *testing.T) {
	b, p, d := plan(t, "hang")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	// The hang mode never writes progress: write one line ourselves once the slicer is up.
	go func() {
		readPid(t, filepath.Join(d, "out", "pid.txt"))
		if f, err := os.OpenFile(p.Pipe, os.O_WRONLY, 0); err == nil {
			f.WriteString("{\"message\":\"x\",\"total_percent\":5}\n")
			f.Close()
		}
	}()
	_, err := Run(ctx, b, p, nil, func(int, string) { panic("boom") })
	if err == nil {
		t.Fatal("a panicking callback must fail the run")
	}
	waitDead(t, readPid(t, filepath.Join(d, "out", "child.pid")))
}
