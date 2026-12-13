package mesh

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func want(t *testing.T, st *Stats, tri int, size [3]float64, vol float64) {
	t.Helper()
	if st.Triangles != tri || st.Size != size || math.Abs(st.VolumeMM3-vol) > 1e-6 {
		t.Fatalf("got %+v, want %d triangles, size %v, volume %v", st, tri, size, vol)
	}
}

func TestBinarySTL(t *testing.T) {
	st, err := Analyze("testdata/cube20.stl", DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	want(t, st, 12, [3]float64{20, 20, 20}, 8000)
	if st.Format != "stl" || st.Min != [3]float64{0, 0, 0} || st.Max != [3]float64{20, 20, 20} {
		t.Fatalf("%+v", st)
	}
}

func TestOBJQuadsAreFans(t *testing.T) {
	st, err := Analyze("testdata/cube20.obj", DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	want(t, st, 12, [3]float64{20, 20, 20}, 8000)
}

// binarySTL writes one tetrahedron-like set of facets: a right pyramid with 4 triangles is enough.
func binarySTL(tris [][9]float32, count uint32) []byte {
	var b bytes.Buffer
	b.Write(make([]byte, 80))
	binary.Write(&b, binary.LittleEndian, count)
	for _, t := range tris {
		binary.Write(&b, binary.LittleEndian, [3]float32{})
		binary.Write(&b, binary.LittleEndian, t)
		b.Write([]byte{0, 0})
	}
	return b.Bytes()
}

func TestBinarySTLAndItsLies(t *testing.T) {
	d := t.TempDir()
	// the corner tetrahedron 10 x 10 x 10: volume 10*10*10/6
	tris := [][9]float32{
		{0, 0, 0, 0, 10, 0, 10, 0, 0}, {0, 0, 0, 10, 0, 0, 0, 0, 10},
		{0, 0, 0, 0, 0, 10, 0, 10, 0}, {10, 0, 0, 0, 10, 0, 0, 0, 10},
	}
	ok := filepath.Join(d, "tet.stl")
	os.WriteFile(ok, binarySTL(tris, 4), 0o644)
	st, err := Analyze(ok, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	want(t, st, 4, [3]float64{10, 10, 10}, 1000.0/6)
	lie := filepath.Join(d, "lie.stl") // header says 1000 facets, the file holds 4: neither binary nor ASCII
	os.WriteFile(lie, binarySTL(tris, 1000), 0o644)
	if _, err := Analyze(lie, DefaultLimits); !errors.Is(err, ErrFormat) {
		t.Fatalf("lie: %v", err)
	}
}

func TestRefusals(t *testing.T) {
	d := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(d, name)
		os.WriteFile(p, []byte(body), 0o644)
		return p
	}
	cases := []struct {
		name string
		path string
		lim  Limits
		want error
	}{
		{"not a mesh extension", write("a.step", "ISO-10303"), DefaultLimits, ErrUnsupported},
		{"empty stl", write("e.stl", "solid e\nendsolid e\n"), DefaultLimits, ErrFormat},
		{"garbage", write("g.stl", "hello world"), DefaultLimits, ErrFormat},
		{"half a facet", write("h.stl", "solid h\nvertex 0 0 0\nvertex 1 0 0\n"), DefaultLimits, ErrFormat},
		{"bad number", write("n.stl", "solid n\nvertex 0 0 x\n"), DefaultLimits, ErrFormat},
		{"nan coordinate", write("nan.stl", "solid n\nvertex 0 0 0\nvertex nan 0 0\nvertex 0 1 0\n"), DefaultLimits, ErrFormat},
		{"huge coordinate", write("big.stl", "solid n\nvertex 0 0 0\nvertex 1e12 0 0\nvertex 0 1 0\n"), DefaultLimits, ErrFormat},
		{"too many triangles", "testdata/cube20.stl", Limits{MaxFile: 1 << 20, MaxTriangles: 5}, ErrTooMany},
		{"obj index out of range", write("o.obj", "v 0 0 0\nv 1 0 0\nf 1 2 9\n"), DefaultLimits, ErrFormat},
		{"obj without faces", write("p.obj", "v 0 0 0\n"), DefaultLimits, ErrFormat},
	}
	for _, c := range cases {
		if _, err := Analyze(c.path, c.lim); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
	if _, err := Analyze("testdata/cube20.stl", Limits{MaxFile: 10, MaxTriangles: 100}); err == nil {
		t.Error("file over the size limit must be refused")
	}
}

func TestLongLineDoesNotCrash(t *testing.T) {
	p := filepath.Join(t.TempDir(), "long.obj")
	os.WriteFile(p, bytes.Repeat([]byte("v "), 100000), 0o644)
	if _, err := Analyze(p, DefaultLimits); err == nil {
		t.Fatal("a 200 kB line must be an error, not a success")
	}
}

func asciiTriangle(a, b, c [3]float64) string {
	f := func(v [3]float64) string { return fmt.Sprintf("vertex %g %g %g\n", v[0], v[1], v[2]) }
	return "facet normal 0 0 0\nouter loop\n" + f(a) + f(b) + f(c) + "endloop\nendfacet\n"
}

// A real ASCII STL (the file above is binary), tetrahedron wound outward, then the same one inverted.
func TestAsciiSTLAndInvertedNormalsWarn(t *testing.T) {
	p0, p1, p2, p3 := [3]float64{0, 0, 0}, [3]float64{10, 0, 0}, [3]float64{0, 10, 0}, [3]float64{0, 0, 10}
	out := "solid t\n" + asciiTriangle(p0, p2, p1) + asciiTriangle(p0, p1, p3) + asciiTriangle(p1, p2, p3) + asciiTriangle(p2, p0, p3) + "endsolid t\n"
	inv := "solid t\n" + asciiTriangle(p0, p1, p2) + asciiTriangle(p0, p3, p1) + asciiTriangle(p1, p3, p2) + asciiTriangle(p2, p3, p0) + "endsolid t\n"
	d := t.TempDir()
	write := func(name, body string) *Stats {
		p := filepath.Join(d, name)
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		st, err := Analyze(p, DefaultLimits)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	a, b := write("out.stl", out), write("inv.stl", inv)
	if a.Triangles != 4 || math.Abs(a.VolumeMM3-1000.0/6) > 1e-6 || len(a.Warnings) != 0 {
		t.Fatalf("outward: %+v", a)
	}
	if math.Abs(b.VolumeMM3-1000.0/6) > 1e-6 || len(b.Warnings) != 1 || !strings.Contains(b.Warnings[0], "negative volume") {
		t.Fatalf("inverted: %+v", b)
	}
}

func TestOBJVertexCountIsBounded(t *testing.T) {
	p := filepath.Join(t.TempDir(), "many.obj")
	var sb strings.Builder
	for i := 0; i < 50; i++ {
		sb.WriteString("v 1 2 3\n")
	}
	if err := os.WriteFile(p, []byte(sb.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Analyze(p, Limits{MaxFile: 1 << 20, MaxTriangles: 10}); !errors.Is(err, ErrTooMany) {
		t.Fatalf("%v", err)
	}
}
