package main

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProbeBuildUsesTheHelpersOwnBuilders(t *testing.T) {
	for args, want := range map[string]string{
		"pause":                           `"command":"pause"`,
		"temp bed 60":                     `M140 S60`,
		"slot 1 GFA00 PLA 0A2989 190 240": `"tray_info_idx":"GFA00"`,
		"print bambu-1.3mf 1 0":           `"ams_mapping":[0]`,
		"print bambu-1.3mf 1 -1":          `"use_ams":false`,
	} {
		c, err := probeBuild(strings.Fields(args))
		if err != nil || !strings.Contains(string(c.Payload()), want) {
			t.Errorf("%s: %v %s", args, err, c.Payload())
		}
	}
	for _, bad := range []string{"", "temp nozzle 999", "temp", "slot 1", "format"} {
		if len(bad) > 0 {
			if _, err := probeBuild(strings.Fields(bad)); err == nil {
				t.Errorf("%q must fail", bad)
			}
		}
	}
}

// Without a usable /dev/tty (a missing one, or a file that is not a terminal) send and put refuse before they
// connect, whatever stdin is.
func TestProbeSendNeedsATerminal(t *testing.T) {
	dir := t.TempDir()
	regular := filepath.Join(dir, "fake-tty")
	if err := os.WriteFile(regular, []byte("SEND\n"), 0o600); err != nil { // would answer SEND if it were trusted
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(dir, "absent"), regular} {
		old := ttyPath
		ttyPath = path
		err := probeSend(context.Background(), config{host: "127.0.0.1", serial: "01P00A123456", code: "12345678"}, filepath.Join(dir, "o.jsonl"), []string{"stop"})
		if err == nil || !strings.Contains(err.Error(), "terminal") {
			t.Fatalf("%s: %v", path, err)
		}
		err = probePut(context.Background(), config{host: "127.0.0.1", serial: "01P00A123456", code: "12345678"}, regular, "a.3mf")
		if err == nil || !strings.Contains(err.Error(), "terminal") {
			t.Fatalf("put %s: %v", path, err)
		}
		ttyPath = old
	}
}

func TestProbeBuildRefusesWordsThatAreNotNumbers(t *testing.T) {
	for _, bad := range []string{"temp bed sixty", "slot x GFA00 PLA 0A2989 190 240", "print a.3mf one 0", "print a.3mf 1 zero"} {
		if _, err := probeBuild(strings.Fields(bad)); err == nil || !strings.Contains(err.Error(), "not a number") {
			t.Errorf("%q: %v", bad, err)
		}
	}
}

func TestProbeRecordDropsUserIDAtAnyDepth(t *testing.T) {
	f, err := os.Create(filepath.Join(t.TempDir(), "out.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	p := &probeConn{mask: func(s string) string { return s }, out: w, f: f}
	p.record("report", []byte(`{"user_id":"1234","print":{"gcode_state":"IDLE","user_id":"5678","tasks":[{"user_id":"9","n":1}]}}`))
	_ = w.Flush()
	b, _ := os.ReadFile(f.Name())
	got := string(b)
	if strings.Contains(got, "user_id") || strings.Contains(got, "1234") || strings.Contains(got, "5678") {
		t.Fatalf("user_id survived: %s", got)
	}
	if !strings.Contains(got, `"gcode_state":"IDLE"`) || !strings.Contains(got, `"n":1`) {
		t.Fatalf("the rest was lost: %s", got)
	}
}
