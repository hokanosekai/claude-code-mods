package slicer

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDetectOrder(t *testing.T) {
	look := func(found map[string]string) func(string) (string, error) {
		return func(n string) (string, error) {
			if p, ok := found[n]; ok {
				return p, nil
			}
			return "", os.ErrNotExist
		}
	}
	noGlob := func(string) ([]string, error) { return nil, nil }
	files := func(paths ...string) func(string) bool {
		return func(p string) bool {
			for _, x := range paths {
				if x == p {
					return true
				}
			}
			return false
		}
	}
	cases := []struct {
		name string
		pr   Probe
		path string
		want Binary
		err  bool
	}{
		{"explicit wins", Probe{IsFile: files("/opt/bs"), LookPath: look(map[string]string{"bambustudio": "/usr/bin/bambustudio"})}, "/opt/bs", Binary{"/opt/bs", "native"}, false},
		{"explicit must exist", Probe{IsFile: files()}, "/nope", Binary{}, true},
		{"PATH name", Probe{LookPath: look(map[string]string{"bambu-studio": "/usr/local/bin/bambu-studio"}), Glob: noGlob, IsFile: files()}, "", Binary{"/usr/local/bin/bambu-studio", "native"}, false},
		{"appimage in ~/Applications", Probe{LookPath: look(nil), Home: "/h", IsFile: files(), Glob: func(p string) ([]string, error) {
			if strings.HasPrefix(p, "/h/Applications/") {
				return []string{"/h/Applications/Bambu_Studio.AppImage"}, nil
			}
			return nil, nil
		}}, "", Binary{"/h/Applications/Bambu_Studio.AppImage", "appimage"}, false},
		{"flatpak is refused", Probe{LookPath: look(map[string]string{"flatpak": "/usr/bin/flatpak"}), Glob: noGlob, IsFile: files(), FlatpakInfo: func() bool { return true }}, "", Binary{}, true},
		{"macOS app", Probe{LookPath: look(nil), Glob: noGlob, GOOS: "darwin", IsFile: files("/Applications/BambuStudio.app/Contents/MacOS/BambuStudio")}, "", Binary{"/Applications/BambuStudio.app/Contents/MacOS/BambuStudio", "native"}, false},
		{"nothing", Probe{LookPath: look(nil), Glob: noGlob, IsFile: files()}, "", Binary{}, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := Detect(c.path, c.pr)
			if (err != nil) != c.err || got != c.want {
				t.Fatalf("got %+v %v", got, err)
			}
		})
	}
}

func TestMinimalEnvKeepsOnlyTheAllowList(t *testing.T) {
	parent := []string{
		"PATH=/usr/bin:/bin", "LANG=fr_FR.UTF-8", "HOME=/home/real", "DISPLAY=:0",
		"BAMBU_ACCESS_CODE=12345678", "BAMBU_SERIAL=01P00A123456", "ANTHROPIC_API_KEY=sk-x", "AWS_SECRET_ACCESS_KEY=y", "SSH_AUTH_SOCK=/run/s",
		"TMPDIR=/tmp/x", "malformed",
	}
	got := minimalEnv(parent, "/job/home", "linux")
	want := []string{"HOME=/job/home", "LANG=fr_FR.UTF-8", "PATH=/usr/bin:/bin"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	win := minimalEnv([]string{"Path=C:\\Windows", "SystemRoot=C:\\Windows", "BAMBU_ACCESS_CODE=1"}, `C:\job\home`, "windows")
	if strings.Contains(strings.Join(win, "|"), "BAMBU") || !strings.Contains(strings.Join(win, "|"), `PATH=C:\Windows`) {
		t.Fatalf("windows %v", win)
	}
}

func TestArgv(t *testing.T) {
	p := Plan{Dir: "/d/j1", DataDir: "/d/j1/datadir", OutDir: "/d/j1/out", Source: "src/model.stl", Machine: "m.json", Process: "p.json", Filaments: []string{"f1.json", "f2.json"}, Export: "out.3mf", Pipe: "/d/j1/progress"}
	want := []string{"/usr/bin/bambustudio", "--datadir", "/d/j1/datadir", "--slice", "0", "--skip-useless-pick", "--load-settings", "m.json;p.json",
		"--load-filaments", "f1.json;f2.json", "--export-3mf", "out.3mf", "--outputdir", "/d/j1/out", "--pipe", "/d/j1/progress", "src/model.stl"}
	if got := (Binary{Path: "/usr/bin/bambustudio", Kind: "appimage"}).Argv(p); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	p.Pipe, p.Plate = "", 2
	got := (Binary{Path: "/usr/bin/bambustudio", Kind: "native"}).Argv(p)
	if got[3] != "--slice" || got[4] != "2" || got[len(got)-1] != "src/model.stl" || strings.Contains(strings.Join(got, " "), "--pipe") {
		t.Fatalf("argv %v", got)
	}
}

func TestReadResult(t *testing.T) {
	r, err := ReadResult("testdata/result_ok.json")
	if err != nil {
		t.Fatal(err)
	}
	if r.Code != 0 || r.Message != "Success." || len(r.Plates) != 1 {
		t.Fatalf("%+v", r)
	}
	p := r.Plates[0]
	if p.Index != 1 || p.TimeSec != 545 || !reflect.DeepEqual(p.Grams, []float64{3.75, 1.25}) || p.Warning != "Some warning" {
		t.Fatalf("%+v", p)
	}
	if _, err := ReadResult("testdata/nope.json"); err == nil {
		t.Fatal("missing")
	}
}

// Runs against a shell stand-in, so these need a POSIX shell.
func plan(t *testing.T, mode string) (Binary, Plan, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell stand-in")
	}
	d := t.TempDir()
	if err := os.MkdirAll(filepath.Join(d, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(d, "src", "model.stl"), []byte(mode+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	sh, _ := filepath.Abs("testdata/fake-slicer.sh")
	return Binary{Path: sh, Kind: "native"}, Plan{
		Dir: d, DataDir: filepath.Join(d, "datadir"), OutDir: filepath.Join(d, "out"), Source: "src/model.stl",
		Machine: "m.json", Process: "p.json", Filaments: []string{"f.json"}, Export: "out.3mf", Pipe: filepath.Join(d, "progress"),
	}, d
}

func TestRunOK(t *testing.T) {
	b, p, d := plan(t, "ok")
	var mu sync.Mutex
	var seen []int
	res, err := Run(context.Background(), b, p, []string{"PATH=/usr/bin:/bin", "BAMBU_ACCESS_CODE=12345678", "BAMBU_SERIAL=01P00A123456", "ANTHROPIC_API_KEY=sk-secret"}, func(pct int, msg string) {
		mu.Lock()
		seen = append(seen, pct)
		mu.Unlock()
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Code != 0 || len(res.Plates) != 1 || res.Plates[0].TimeSec != 3600 {
		t.Fatalf("%+v", res)
	}
	if _, err := os.Stat(filepath.Join(d, "out", "out.3mf")); err != nil {
		t.Fatal("exported 3MF missing")
	}
	mu.Lock()
	if !reflect.DeepEqual(seen, []int{6, 75}) {
		t.Fatalf("progress %v", seen)
	}
	mu.Unlock()
	env, _ := os.ReadFile(filepath.Join(d, "out", "env.txt"))
	for _, secret := range []string{"12345678", "01P00A123456", "sk-secret", "BAMBU_", "ANTHROPIC"} {
		if strings.Contains(string(env), secret) {
			t.Fatalf("%q leaked into the slicer environment:\n%s", secret, env)
		}
	}
	if !strings.Contains(string(env), "HOME="+filepath.Join(d, "home")) {
		t.Fatalf("HOME must be the job scratch:\n%s", env)
	}
	if cwd, _ := os.ReadFile(filepath.Join(d, "out", "cwd.txt")); strings.TrimSpace(string(cwd)) != d {
		t.Fatalf("cwd %q", cwd)
	}
	if _, err := os.Stat(p.Pipe); !os.IsNotExist(err) {
		t.Fatal("the FIFO must be removed")
	}
}

func TestRunFailureAndMissingResult(t *testing.T) {
	b, p, _ := plan(t, "fail")
	res, err := Run(context.Background(), b, p, nil, nil)
	if err != nil || res.Code != -17 || !strings.Contains(res.Message, "not compatible") {
		t.Fatalf("fail: %+v %v", res, err)
	}
	b, p, _ = plan(t, "noresult")
	if _, err := Run(context.Background(), b, p, nil, func(int, string) {}); err == nil || !strings.Contains(err.Error(), "cannot open display") {
		t.Fatalf("noresult must surface the last stderr line: %v", err)
	}
}

func TestRunCancelKillsTheWholeGroup(t *testing.T) {
	b, p, _ := plan(t, "hang")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := Run(ctx, b, p, []string{"PATH=/usr/bin:/bin"}, func(int, string) {})
	if err == nil || ctx.Err() == nil {
		t.Fatalf("a timeout must be an error: %v", err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("the group was not killed: %v", time.Since(start))
	}
}

func TestFlatpakIsRefusedWithAClearError(t *testing.T) {
	_, err := Detect("", Probe{LookPath: func(string) (string, error) { return "", os.ErrNotExist }, Glob: func(string) ([]string, error) { return nil, nil },
		IsFile: func(string) bool { return false }, FlatpakInfo: func() bool { return true }})
	if !errors.Is(err, ErrFlatpak) || !strings.Contains(err.Error(), "slicer_path") {
		t.Fatalf("%v", err)
	}
}

func TestFlatpakProbeDoesNotInheritTheHelperEnvironment(t *testing.T) {
	c := flatpakInfoCmd("/h", []string{"PATH=/usr/bin", "BAMBU_ACCESS_CODE=12345678", "BAMBU_SERIAL=01P00A123456", "ANTHROPIC_API_KEY=sk-x"})
	if got := strings.Join(c.Env, " "); strings.Contains(got, "12345678") || strings.Contains(got, "01P00A") || strings.Contains(got, "sk-x") || !strings.Contains(got, "HOME=/h") {
		t.Fatalf("env %v", c.Env)
	}
}
