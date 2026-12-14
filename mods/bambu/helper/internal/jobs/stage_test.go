package jobs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const slicedFixture = "../threemf/testdata/ok_two_filaments.3mf"

func TestStageCopiesHashesAndRegistersAnExternal3mf(t *testing.T) {
	f := setup(t, "ok", nil)
	src := filepath.Join(t.TempDir(), "mine.3mf")
	raw, err := os.ReadFile(slicedFixture)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(src, raw, 0o644)
	s, err := f.m.Stage(src)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(s.ID, "u_") || !s.External || len(s.SHA256) != 64 || !strings.HasPrefix(s.Path, f.data) {
		t.Fatalf("%+v", s)
	}
	got, ok := f.m.Slice(s.ID)
	if !ok || got.Path != s.Path {
		t.Fatal("the staged file must be in the registry")
	}
	// Changing the original afterwards changes nothing: the copy is what counts.
	os.WriteFile(src, []byte("changed"), 0o644)
	b, _ := os.ReadFile(s.Path)
	if string(b) != string(raw) {
		t.Fatal("the staged copy must not follow the original")
	}
}

func TestStageRefusals(t *testing.T) {
	f := setup(t, "ok", nil)
	d := t.TempDir()
	bad := filepath.Join(d, "x.3mf")
	os.WriteFile(bad, []byte("not a zip"), 0o644)
	link := filepath.Join(d, "l.3mf")
	os.Symlink(bad, link)
	for name, p := range map[string]string{
		"relative": "x.3mf", "ext": filepath.Join(d, "x.stl"), "not a 3mf": bad, "link": link,
		"unsliced": "../threemf/testdata/unsliced.3mf", "zip slip": "../threemf/testdata/zipslip.3mf",
	} {
		if abs, err := filepath.Abs(p); err == nil && !filepath.IsAbs(p) && name != "relative" {
			p = abs
		}
		if _, err := f.m.Stage(p); err == nil {
			t.Errorf("%s must be refused", name)
		}
	}
	es, _ := os.ReadDir(filepath.Join(f.data, "jobs"))
	if len(es) != 0 {
		t.Fatalf("a refused stage leaves nothing behind: %v", es)
	}
}
