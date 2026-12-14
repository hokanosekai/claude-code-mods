package main

import (
	"sync"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
)

// libraryTTL is how long a scan of the Studio folder is reused. Short enough that a preset just saved in Studio
// shows within seconds; long enough that the filament index of the actions (keyed on the library) is built once
// per burst of requests instead of once per call.
const libraryTTL = 5 * time.Second

// libCache hands out the same *presets.Library until the TTL passes. A failed scan is not kept.
type libCache struct {
	ttl  time.Duration
	now  func() time.Time
	scan func() (*presets.Library, error)

	mu   sync.Mutex
	lib  *presets.Library
	when time.Time
}

func (c *libCache) get() (*presets.Library, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.lib != nil && c.now().Sub(c.when) < c.ttl {
		return c.lib, nil
	}
	lib, err := c.scan()
	if err != nil {
		c.lib = nil
		return nil, err
	}
	c.lib, c.when = lib, c.now()
	return lib, nil
}
