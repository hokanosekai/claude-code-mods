//go:build linux

package slicer

import "syscall"

// dieWithParent has the kernel kill the slicer if the helper dies without running its cleanup (a crash, a SIGKILL).
func dieWithParent(a *syscall.SysProcAttr) { a.Pdeathsig = syscall.SIGKILL }
