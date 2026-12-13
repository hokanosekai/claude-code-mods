// Package mesh measures STL and OBJ models (bounding box, volume, triangle count) without a slicer.
// Units are taken as millimetres.
package mesh

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
)

var (
	ErrFormat      = errors.New("unreadable mesh")
	ErrTooMany     = errors.New("too many triangles")
	ErrUnsupported = errors.New("unsupported model format")
)

type Limits struct {
	MaxFile      int64
	MaxTriangles int
}

var DefaultLimits = Limits{MaxFile: 200 << 20, MaxTriangles: 5_000_000}

type Stats struct {
	Format    string     `json:"format"` // stl or obj
	Triangles int        `json:"triangles"`
	Min       [3]float64 `json:"min"`
	Max       [3]float64 `json:"max"`
	Size      [3]float64 `json:"size"`
	VolumeMM3 float64    `json:"volumeMm3"` // absolute value of the signed volume
	Warnings  []string   `json:"warnings"`
}

// Analyze reads a .stl or .obj file. STEP and 3MF are not handled here.
func Analyze(path string, lim Limits) (*Stats, error) {
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".stl" && ext != ".obj" {
		return nil, ErrUnsupported
	}
	f, size, err := safefile.OpenRegular(path, lim.MaxFile)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var a acc
	a.limit = lim.MaxTriangles
	st := &Stats{Warnings: []string{}}
	if ext == ".obj" {
		st.Format = "obj"
		err = readOBJ(f, &a)
	} else {
		st.Format = "stl"
		err = readSTL(f, size, &a)
	}
	if err != nil {
		return nil, err
	}
	if a.n == 0 {
		return nil, fmt.Errorf("%w: no triangle", ErrFormat)
	}
	st.Triangles, st.Min, st.Max = a.n, a.min, a.max
	for i := 0; i < 3; i++ {
		st.Size[i] = a.max[i] - a.min[i]
	}
	st.VolumeMM3 = math.Abs(a.vol)
	if st.VolumeMM3 == 0 {
		st.Warnings = append(st.Warnings, "zero volume: open or flat mesh")
	} else if a.vol < 0 {
		st.Warnings = append(st.Warnings, "negative volume: the normals look inverted (the slicer may fix it)")
	}
	return st, nil
}

type vec [3]float64

type acc struct {
	n        int
	any      bool
	limit    int
	min, max vec
	vol      float64
}

func (a *acc) tri(p, q, r vec) error {
	if a.n >= a.limit {
		return ErrTooMany
	}
	for _, v := range [3]vec{p, q, r} {
		for _, c := range v {
			if math.IsNaN(c) || math.IsInf(c, 0) || math.Abs(c) > 1e7 {
				return fmt.Errorf("%w: coordinate out of range", ErrFormat)
			}
		}
		if !a.any {
			a.min, a.max, a.any = v, v, true
			continue
		}
		for i, c := range v {
			a.min[i] = math.Min(a.min[i], c)
			a.max[i] = math.Max(a.max[i], c)
		}
	}
	a.vol += (p[0]*(q[1]*r[2]-q[2]*r[1]) - p[1]*(q[0]*r[2]-q[2]*r[0]) + p[2]*(q[0]*r[1]-q[1]*r[0])) / 6
	a.n++
	return nil
}

func readSTL(f io.ReaderAt, size int64, a *acc) error {
	var head [84]byte
	if _, err := f.ReadAt(head[:], 0); err == nil {
		n := int64(binary.LittleEndian.Uint32(head[80:84]))
		if 84+50*n == size { // the binary layout is exact
			return readBinarySTL(io.NewSectionReader(f, 84, size-84), int(n), a)
		}
	}
	return readASCIISTL(io.NewSectionReader(f, 0, size), a)
}

func readBinarySTL(r io.Reader, n int, a *acc) error {
	br := bufio.NewReaderSize(r, 1<<16)
	var rec [50]byte
	for i := 0; i < n; i++ {
		if _, err := io.ReadFull(br, rec[:]); err != nil {
			return fmt.Errorf("%w: truncated", ErrFormat)
		}
		var v [3]vec
		for j := 0; j < 3; j++ {
			for k := 0; k < 3; k++ {
				v[j][k] = float64(math.Float32frombits(binary.LittleEndian.Uint32(rec[12+j*12+k*4:])))
			}
		}
		if err := a.tri(v[0], v[1], v[2]); err != nil {
			return err
		}
	}
	return nil
}

func readASCIISTL(r io.Reader, a *acc) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<16), 1<<16)
	var pts []vec
	seen := false
	for sc.Scan() {
		fs := strings.Fields(sc.Text())
		if len(fs) == 0 {
			continue
		}
		switch strings.ToLower(fs[0]) {
		case "solid":
			seen = true
		case "vertex":
			v, err := parseVec(fs[1:])
			if err != nil {
				return err
			}
			pts = append(pts, v)
			if len(pts) == 3 {
				if err := a.tri(pts[0], pts[1], pts[2]); err != nil {
					return err
				}
				pts = pts[:0]
			}
		}
	}
	if err := sc.Err(); err != nil {
		return fmt.Errorf("%w: %v", ErrFormat, err)
	}
	if !seen {
		return fmt.Errorf("%w: not an STL", ErrFormat)
	}
	if len(pts) != 0 {
		return fmt.Errorf("%w: a facet has %d vertices", ErrFormat, len(pts))
	}
	return nil
}

func parseVec(fs []string) (vec, error) {
	var v vec
	if len(fs) < 3 {
		return v, fmt.Errorf("%w: short vertex", ErrFormat)
	}
	for i := 0; i < 3; i++ {
		c, err := strconv.ParseFloat(fs[i], 64)
		if err != nil {
			return v, fmt.Errorf("%w: bad number", ErrFormat)
		}
		v[i] = c
	}
	return v, nil
}

// readOBJ handles v and f records; a face of n corners is a fan of n-2 triangles. Negative indices count back.
func readOBJ(r io.Reader, a *acc) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<16), 1<<16)
	var vs []vec
	for sc.Scan() {
		fs := strings.Fields(sc.Text())
		if len(fs) == 0 {
			continue
		}
		switch fs[0] {
		case "v":
			v, err := parseVec(fs[1:])
			if err != nil {
				return err
			}
			if len(vs) >= a.limit { // a closed mesh has fewer vertices than triangles: this bounds memory at about 24 bytes each
				return ErrTooMany
			}
			vs = append(vs, v)
		case "f":
			var ix []vec
			for _, c := range fs[1:] {
				n, err := strconv.Atoi(strings.SplitN(c, "/", 2)[0])
				if err != nil || n == 0 {
					return fmt.Errorf("%w: bad face index", ErrFormat)
				}
				if n < 0 {
					n = len(vs) + n + 1
				}
				if n < 1 || n > len(vs) {
					return fmt.Errorf("%w: face index out of range", ErrFormat)
				}
				ix = append(ix, vs[n-1])
			}
			for i := 1; i+1 < len(ix); i++ {
				if err := a.tri(ix[0], ix[i], ix[i+1]); err != nil {
					return err
				}
			}
		}
	}
	if err := sc.Err(); err != nil {
		return fmt.Errorf("%w: %v", ErrFormat, err)
	}
	return nil
}
