//go:build !windows

package jobs

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// When the helper stops, the slicer must not outlive it: its whole process group is killed and Wait returns.
func TestShutdownKillsTheSlicer(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f := setup(t, "hang", func(c *Config) { c.Ctx = ctx })
	id, err := f.m.Start(f.req())
	if err != nil {
		t.Fatal(err)
	}
	pidFile := filepath.Join(f.data, "jobs", id, "out", "pid.txt")
	var pid int
	for i := 0; i < 250 && pid == 0; i++ {
		if b, err := os.ReadFile(pidFile); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(b)))
		}
		time.Sleep(20 * time.Millisecond)
	}
	if pid == 0 {
		t.Fatal("the slicer never started")
	}
	cancel()
	f.m.Wait(5 * time.Second)
	if err := syscall.Kill(pid, 0); err == nil {
		t.Fatalf("slicer %d is still alive after shutdown", pid)
	}
	if st, _ := f.m.Status(id); st.State != "failed" || st.Error.Code != "cancelled" {
		t.Fatalf("%+v", st)
	}
}
