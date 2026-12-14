package safefile

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestOpenRegularRefusals(t *testing.T) {
	d := t.TempDir()
	real := filepath.Join(d, "a.stl")
	write(t, real, "solid x")
	link := filepath.Join(d, "link.stl")
	if err := os.Symlink(real, link); err != nil {
		t.Skip("no symlinks here")
	}
	if _, _, err := OpenRegular(link, 100); !errors.Is(err, ErrSymlink) {
		t.Fatalf("symlink: %v", err)
	}
	if _, _, err := OpenRegular(d, 100); !errors.Is(err, ErrNotFile) {
		t.Fatalf("dir: %v", err)
	}
	if _, _, err := OpenRegular(real, 3); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("size: %v", err)
	}
	f, n, err := OpenRegular(real, 100)
	if err != nil || n != 7 {
		t.Fatalf("ok: %v %d", err, n)
	}
	f.Close()
}

func TestCopyBoundedHashesAndRefusesOverwrite(t *testing.T) {
	d := t.TempDir()
	src := filepath.Join(d, "a.stl")
	write(t, src, "hello")
	dst := filepath.Join(d, "job", "src", "model.stl")
	sum, n, err := CopyBounded(src, dst, 100)
	if err != nil || n != 5 {
		t.Fatalf("copy: %v %d", err, n)
	}
	if sum != "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" {
		t.Fatalf("sum %s", sum)
	}
	if st, _ := os.Stat(dst); st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode().Perm())
	}
	if _, _, err := CopyBounded(src, dst, 100); err == nil {
		t.Fatal("overwrite must fail")
	}
	if _, _, err := CopyBounded(src, filepath.Join(d, "x"), 4); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("too large: %v", err)
	}
	if _, err := os.Stat(filepath.Join(d, "x")); !os.IsNotExist(err) {
		t.Fatal("partial copy left behind")
	}
}

func TestReasonNamesNoPath(t *testing.T) {
	d := t.TempDir()
	for _, c := range []struct {
		err  error
		want string
	}{
		{ErrSymlink, "symbolic link"},
		{ErrNotFile, "not a regular file"},
		{ErrTooLarge, "too large"},
		{&os.PathError{Op: "open", Path: filepath.Join(d, "secret"), Err: os.ErrNotExist}, "does not exist"},
		{&os.PathError{Op: "open", Path: filepath.Join(d, "secret"), Err: os.ErrPermission}, "cannot be read: permission denied"},
		{errors.New("threemf: bad entry in " + d + "/x.3mf"), "bad entry in <path>/x.3mf"},
	} {
		got := Reason(c.err, d)
		if !strings.Contains(got, c.want) || strings.Contains(got, d) || strings.Contains(got, "secret") {
			t.Errorf("Reason(%v) = %q, want it to say %q and name no path", c.err, got, c.want)
		}
	}
}

func TestGrowthAfterLstatIsTooLarge(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "a.stl")
	write(t, p, "abc")
	afterLstat = func() { write(t, p, "abcdefghij") }
	defer func() { afterLstat = nil }()
	if _, _, err := OpenRegular(p, 5); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("got %v", err)
	}
}
