//go:build !linux && !windows

package slicer

import "syscall"

func dieWithParent(*syscall.SysProcAttr) {}
