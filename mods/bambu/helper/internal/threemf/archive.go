// Package threemf reads the metadata of a 3MF project without extracting it: entry names are checked
// (zip slip), sizes and ratios are bounded (zip bomb), links are refused, and only a few known files are read.
package threemf

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
)

var (
	ErrUnsafe = errors.New("unsafe 3MF")
	ErrTooBig = errors.New("3MF over the size limits")
)

type Limits struct {
	MaxFile    int64 // the .3mf file itself
	MaxEntries int
	MaxTotal   int64 // sum of declared uncompressed sizes
	MaxEntry   int64 // one declared uncompressed size
	MaxRatio   int64 // uncompressed / compressed, for entries over RatioFloor
	RatioFloor int64
	MaxMeta    int64 // bytes read from one metadata entry
}

var DefaultLimits = Limits{
	MaxFile: 200 << 20, MaxEntries: 5000, MaxTotal: 2 << 30, MaxEntry: 1 << 30,
	MaxRatio: 200, RatioFloor: 1 << 20, MaxMeta: 8 << 20,
}

// Archive is a validated 3MF. Validation happens in Open; nothing is written to disk.
type Archive struct {
	f     *os.File
	zr    *zip.Reader
	lim   Limits
	files map[string]*zip.File
}

func (a *Archive) Close() error { return a.f.Close() }

func (a *Archive) Has(name string) bool { _, ok := a.files[name]; return ok }

// Read returns an entry's content, failing when it is missing or longer than max (the declared size is not trusted).
func (a *Archive) Read(name string, max int64) ([]byte, error) {
	zf, ok := a.files[name]
	if !ok {
		return nil, os.ErrNotExist
	}
	rc, err := zf.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, fmt.Errorf("%w: %s is over %d bytes", ErrTooBig, name, max)
	}
	return b, nil
}

// Open validates the whole entry table before anything is read.
func Open(path string, lim Limits) (*Archive, error) {
	f, size, err := safefile.OpenRegular(path, lim.MaxFile)
	if err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(f, size)
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) { // an insecure name is refused by validate, with its own message
		f.Close()
		return nil, fmt.Errorf("%w: not a zip archive", ErrUnsafe)
	}
	a := &Archive{f: f, zr: zr, lim: lim, files: map[string]*zip.File{}}
	if err := a.validate(); err != nil {
		f.Close()
		return nil, err
	}
	return a, nil
}

func (a *Archive) validate() error {
	if len(a.zr.File) > a.lim.MaxEntries {
		return fmt.Errorf("%w: %d entries, limit %d", ErrTooBig, len(a.zr.File), a.lim.MaxEntries)
	}
	var total int64
	for _, zf := range a.zr.File {
		if why := badName(zf.Name); why != "" {
			return fmt.Errorf("%w: entry name %s", ErrUnsafe, why)
		}
		if zf.Flags&1 != 0 {
			return fmt.Errorf("%w: an encrypted entry", ErrUnsafe)
		}
		if zf.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%w: a symbolic link entry", ErrUnsafe)
		}
		if _, dup := a.files[zf.Name]; dup {
			return fmt.Errorf("%w: duplicate entry", ErrUnsafe)
		}
		a.files[zf.Name] = zf
		u := zf.UncompressedSize64
		if u > uint64(a.lim.MaxEntry) {
			return fmt.Errorf("%w: an entry declares %d bytes", ErrTooBig, u)
		}
		if int64(u) > a.lim.RatioFloor && zf.CompressedSize64 > 0 && int64(u)/int64(zf.CompressedSize64) > a.lim.MaxRatio {
			return fmt.Errorf("%w: compression ratio over %d", ErrTooBig, a.lim.MaxRatio)
		}
		if total += int64(u); total > a.lim.MaxTotal {
			return fmt.Errorf("%w: declared size over %d bytes", ErrTooBig, a.lim.MaxTotal)
		}
	}
	return nil
}

// badName returns why an entry name must not be trusted, or "".
func badName(n string) string {
	if n == "" || len(n) > 255 {
		return "has a bad length"
	}
	for _, r := range n {
		if r < 0x20 || r == 0x7f || r == '\\' {
			return "has a control character or a backslash"
		}
	}
	if strings.HasPrefix(n, "/") || (len(n) >= 2 && n[1] == ':') {
		return "is absolute"
	}
	for _, seg := range strings.Split(strings.TrimSuffix(n, "/"), "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "escapes its folder"
		}
	}
	return ""
}
