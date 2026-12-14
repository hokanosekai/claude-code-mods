package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

// With no printer configured the helper must not exit: presets (and the rest) are served, no MQTT is attempted,
// and it stops when its stdin closes.
func TestRunWithoutPrinterServesRequestsAndStopsAtEOF(t *testing.T) {
	t.Setenv("BAMBU_STUDIO_DIR", "../../internal/presets/testdata/studio")

	inR, inW, _ := os.Pipe()
	outR, outW, _ := os.Pipe()
	oldIn, oldOut := os.Stdin, os.Stdout
	os.Stdin, os.Stdout = inR, outW
	t.Cleanup(func() { os.Stdin, os.Stdout = oldIn, oldOut })

	done := make(chan int, 1)
	go func() { done <- run(context.Background(), config{}, func(s string) string { return s }) }()

	lines := bufio.NewScanner(outR)
	lines.Buffer(make([]byte, 0, 4096), 1<<20)
	next := func() map[string]any {
		t.Helper()
		got := make(chan map[string]any, 1)
		go func() {
			if lines.Scan() {
				var m map[string]any
				_ = json.Unmarshal(lines.Bytes(), &m)
				got <- m
			} else {
				got <- nil
			}
		}()
		select {
		case m := <-got:
			return m
		case <-time.After(5 * time.Second):
			t.Fatal("no line from the helper")
			return nil
		}
	}

	if h := next(); h["t"] != "hello" {
		t.Fatalf("first line %v", h)
	}
	if _, err := inW.WriteString(`{"id":"r1","method":"presets.list","params":{"kind":"machine"}}` + "\n"); err != nil {
		t.Fatal(err)
	}
	r := next()
	res, _ := r["result"].(map[string]any)
	items, _ := res["items"].([]any)
	if r["t"] != "res" || r["id"] != "r1" || len(items) == 0 {
		t.Fatalf("presets.list answered %v", r)
	}
	select {
	case code := <-done:
		t.Fatalf("exited early with %d", code)
	case <-time.After(150 * time.Millisecond):
	}
	inW.Close()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit %d", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("still running after stdin closed")
	}
}

func TestPrinterNeedsAllThree(t *testing.T) {
	for _, c := range []config{{}, {host: "h"}, {host: "h", serial: "s"}, {serial: "s", code: "c"}} {
		if c.printer() {
			t.Fatalf("%+v must not count as a printer", c)
		}
	}
	if !(config{host: "h", serial: "s", code: "c"}).printer() {
		t.Fatal("all three set")
	}
}
