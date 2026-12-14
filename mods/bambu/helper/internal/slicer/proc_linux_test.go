//go:build linux

package slicer

import (
	"os/exec"
	"syscall"
	"testing"
)

func TestSlicerDiesWithTheHelperOnLinux(t *testing.T) {
	c := exec.Command("true")
	setGroup(c)
	if c.SysProcAttr == nil || !c.SysProcAttr.Setpgid || c.SysProcAttr.Pdeathsig != syscall.SIGKILL {
		t.Fatalf("%+v", c.SysProcAttr)
	}
}
