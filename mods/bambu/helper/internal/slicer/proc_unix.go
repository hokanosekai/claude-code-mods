//go:build !windows

package slicer

import (
	"os"
	"os/exec"
	"syscall"
)

func setGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	dieWithParent(cmd.SysProcAttr)
}

// killGroup ends the slicer and everything it started (an AppImage runtime has children).
func killGroup(cmd *exec.Cmd) error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }

func mkfifo(path string) error { return syscall.Mkfifo(path, 0o600) }

// openFIFO opens the progress FIFO for reading and writing without blocking: it never waits for the CLI, and
// closing it ends a pending read.
func openFIFO(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDWR|syscall.O_NONBLOCK, 0)
}
