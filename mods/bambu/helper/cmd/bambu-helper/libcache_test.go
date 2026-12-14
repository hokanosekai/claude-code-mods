package main

import (
	"errors"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
)

func TestLibCacheReusesTheLibraryUntilTheTTL(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	scans := 0
	var fail error
	c := &libCache{ttl: 5 * time.Second, now: func() time.Time { return now }, scan: func() (*presets.Library, error) {
		scans++
		if fail != nil {
			return nil, fail
		}
		return &presets.Library{}, nil
	}}
	a, _ := c.get()
	now = now.Add(4 * time.Second)
	b, _ := c.get()
	if a != b || scans != 1 {
		t.Fatalf("not cached: scans=%d", scans)
	}
	now = now.Add(2 * time.Second)
	d, _ := c.get()
	if d == a || scans != 2 {
		t.Fatalf("not refreshed after the TTL: scans=%d", scans)
	}
	fail = errors.New("gone")
	now = now.Add(10 * time.Second)
	if _, err := c.get(); err == nil {
		t.Fatal("a failed scan must surface")
	}
}
