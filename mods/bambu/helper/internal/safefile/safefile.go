// Package safefile opens and copies user-supplied files without following links and within a size bound.
package safefile

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

var (
	ErrSymlink  = errors.New("symbolic links are refused")
	ErrNotFile  = errors.New("not a regular file")
	ErrTooLarge = errors.New("file too large")
)

// afterLstat is a test hook that runs between the inspection and the open.
var afterLstat func()

// OpenRegular opens path for reading. The last path element must be a regular file, not a link,
// no bigger than max; the opened file must be the one that was inspected (a swap in between is refused).
// Links in parent directories are not rejected: the path is the user's own.
func OpenRegular(path string, max int64) (*os.File, int64, error) {
	li, err := os.Lstat(path)
	if err != nil {
		return nil, 0, err
	}
	if li.Mode()&os.ModeSymlink != 0 {
		return nil, 0, ErrSymlink
	}
	if !li.Mode().IsRegular() {
		return nil, 0, ErrNotFile
	}
	if li.Size() > max {
		return nil, 0, fmt.Errorf("%w: %d bytes, limit %d", ErrTooLarge, li.Size(), max)
	}
	if afterLstat != nil {
		afterLstat()
	}
	f, err := openNoFollow(path)
	if err != nil {
		return nil, 0, err
	}
	fi, err := f.Stat()
	if err == nil && (!fi.Mode().IsRegular() || !os.SameFile(li, fi)) {
		err = ErrNotFile
	}
	if err == nil && fi.Size() > max {
		err = fmt.Errorf("%w: %d bytes, limit %d", ErrTooLarge, fi.Size(), max)
	}
	if err != nil {
		f.Close()
		return nil, 0, err
	}
	return f, fi.Size(), nil
}

// CopyBounded copies src to the new file dst (mode 0600, created exclusively, parent 0700) and returns
// the sha256 of the copy and its size. The copy stops one byte past max and fails then.
func CopyBounded(src, dst string, max int64) (string, int64, error) {
	in, _, err := OpenRegular(src, max)
	if err != nil {
		return "", 0, err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", 0, err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", 0, err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, h), io.LimitReader(in, max+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > max {
		err = ErrTooLarge
	}
	if err != nil {
		os.Remove(dst)
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// SHA256File hashes a regular file (links refused).
func SHA256File(path string) (string, error) {
	f, _, err := OpenRegular(path, 1<<62)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Reason says what is wrong with a source file, in a sentence with no path in it: a message that reaches Claude
// never names a file or a folder. paths are removed from any text that is not one of the known failures.
func Reason(err error, paths ...string) string {
	var pe *fs.PathError
	switch {
	case errors.Is(err, ErrSymlink):
		return "the source is a symbolic link"
	case errors.Is(err, ErrNotFile):
		return "the source is not a regular file"
	case errors.Is(err, ErrTooLarge):
		return "the source is too large"
	case errors.Is(err, fs.ErrNotExist):
		return "the source does not exist"
	case errors.As(err, &pe):
		return "the source cannot be read: " + scrub(pe.Err.Error(), paths...)
	}
	return scrub(err.Error(), paths...)
}

func scrub(msg string, paths ...string) string {
	for _, p := range paths {
		if p != "" {
			msg = strings.ReplaceAll(msg, p, "<path>")
		}
	}
	return untrusted.Clean(msg, 200)
}
