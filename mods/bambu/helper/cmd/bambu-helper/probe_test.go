package main

import (
	"context"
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

// Under test stdin is not a terminal: probe send must refuse before it even connects.
func TestProbeSendNeedsATerminal(t *testing.T) {
	err := probeSend(context.Background(), config{host: "127.0.0.1", serial: "01P00A123456", code: "12345678"}, t.TempDir()+"/o.jsonl", []string{"stop"})
	if err == nil || !strings.Contains(err.Error(), "terminal") {
		t.Fatalf("%v", err)
	}
}
