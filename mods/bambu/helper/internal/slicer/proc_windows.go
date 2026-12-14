//go:build windows

package slicer

import (
	"errors"
	"os"
	"os/exec"
)

func setGroup(cmd *exec.Cmd) {}

func killGroup(cmd *exec.Cmd) error { return cmd.Process.Kill() }

func mkfifo(string) error { return errors.New("no FIFO on Windows: progress is not reported") }

func openFIFO(string) (*os.File, error) { return nil, errors.New("no FIFO on Windows") }
