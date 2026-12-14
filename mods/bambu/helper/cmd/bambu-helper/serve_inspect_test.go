package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInspectAndAnalyzeRefuseRelativeAndWrongTypes(t *testing.T) {
	abs3mf, _ := filepath.Abs("../../internal/threemf/testdata/ok_two_filaments.3mf")
	m := call(t, opts(), "inspect", `{"path":`+quote(abs3mf)+`}`)
	if len(m["result"].(map[string]any)["filaments"].([]any)) != 2 {
		t.Fatalf("%v", m)
	}
	for _, c := range []struct{ method, params string }{
		{"inspect", `{"path":"x.3mf"}`}, {"inspect", `{"path":"/tmp/x.stl"}`},
		{"analyze", `{"path":"x.stl"}`}, {"analyze", `{"path":"/tmp/x.3mf"}`},
	} {
		if m := call(t, opts(), c.method, c.params); m["error"].(map[string]any)["code"] != "bad_params" {
			t.Errorf("%s %s: %v", c.method, c.params, m)
		}
	}
	stl, _ := filepath.Abs("../../internal/mesh/testdata/cube20.stl")
	m = call(t, opts(), "analyze", `{"path":`+quote(stl)+`}`)
	if v := m["result"].(map[string]any)["volumeMm3"].(float64); v < 7999.99 || v > 8000.01 {
		t.Fatalf("%v", m)
	}
}

// source_refused says what is wrong with the file, never where it is.
func TestSourceRefusedNamesNoPath(t *testing.T) {
	d := t.TempDir()
	missing := filepath.Join(d, "secret-folder-name", "gone.3mf")
	junk := filepath.Join(d, "junk.stl")
	os.WriteFile(junk, []byte("solid"), 0o600)
	link := filepath.Join(d, "link.stl")
	if err := os.Symlink(junk, link); err != nil {
		t.Skip("no symlinks here")
	}
	for _, c := range []struct{ method, path string }{{"inspect", missing}, {"analyze", junk}, {"analyze", link}} {
		m := call(t, opts(), c.method, `{"path":`+quote(c.path)+`}`)
		e, _ := m["error"].(map[string]any)
		if e["code"] != "source_refused" {
			t.Fatalf("%s %s: %v", c.method, c.path, m)
		}
		if msg, _ := e["message"].(string); strings.Contains(msg, d) || strings.Contains(msg, "secret-folder-name") {
			t.Fatalf("the message names a path: %q", msg)
		}
	}
}
