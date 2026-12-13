//go:build unix

package safefile

import (
	"os"
	"syscall"
)

// openNoFollow never follows a link in the last element and never blocks on a fifo or a device.
// A regular file ignores O_NONBLOCK, so reads are unaffected.
func openNoFollow(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
