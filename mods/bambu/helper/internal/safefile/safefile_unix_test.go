//go:build unix

package safefile

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestSwapForFIFOAfterLstatDoesNotBlock(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "a.stl")
	write(t, p, "solid x")
	afterLstat = func() {
		os.Remove(p)
		if err := syscall.Mkfifo(p, 0o600); err != nil {
			t.Skip("no fifo")
		}
	}
	defer func() { afterLstat = nil }()
	done := make(chan error, 1)
	go func() { _, _, err := OpenRegular(p, 100); done <- err }()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a fifo must be refused")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("OpenRegular blocks on a fifo")
	}
}
