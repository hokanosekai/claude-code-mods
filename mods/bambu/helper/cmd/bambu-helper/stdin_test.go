package main

import (
	"io"
	"testing"
	"time"
)

func TestCancelOnEOF(t *testing.T) {
	pr, pw := io.Pipe()
	called := make(chan struct{})
	go cancelOnEOF(pr, func() { close(called) })
	select {
	case <-called:
		t.Fatal("cancelled before EOF: a quiet parent must not stop the helper")
	case <-time.After(100 * time.Millisecond):
	}
	pw.Close()
	select {
	case <-called:
	case <-time.After(2 * time.Second):
		t.Fatal("not cancelled at EOF")
	}
}
