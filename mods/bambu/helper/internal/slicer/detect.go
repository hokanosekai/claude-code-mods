// Package slicer finds the Bambu Studio executable and runs its CLI headless, with a minimal environment.
package slicer

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// Binary is how to start the slicer: Path is the executable, Kind says how (appimage, native).
type Binary struct {
	Path string
	Kind string
}

type Probe struct {
	LookPath    func(string) (string, error)
	Glob        func(string) ([]string, error)
	IsFile      func(string) bool
	FlatpakInfo func() bool
	Home        string
	GOOS        string
}

func DefaultProbe(home string) Probe {
	return Probe{
		LookPath: exec.LookPath,
		Glob:     filepath.Glob,
		IsFile:   func(p string) bool { st, err := os.Stat(p); return err == nil && st.Mode().IsRegular() },
		FlatpakInfo: func() bool {
			scratch, err := os.MkdirTemp("", "bambu-probe-")
			if err != nil {
				return false
			}
			defer os.RemoveAll(scratch)
			return flatpakInfoCmd(scratch, os.Environ()).Run() == nil
		},
		Home: home,
		GOOS: runtime.GOOS,
	}
}

// flatpakInfoCmd asks Flatpak whether Bambu Studio is installed. It never gets the helper's own environment: that
// holds the access code and the serial.
func flatpakInfoCmd(home string, parent []string) *exec.Cmd {
	c := exec.Command("flatpak", "info", FlatpakID)
	c.Env = MinimalEnv(parent, home)
	c.Dir = os.TempDir()
	return c
}

const FlatpakID = "com.bambulab.BambuStudio"

var ErrNoSlicer = errors.New("Bambu Studio not found: set slicer_path")

// ErrFlatpak: a Flatpak install ignores the minimal environment and the scratch HOME and grants itself folders,
// so 0.2 does not run it. Set slicer_path to a native build or an AppImage.
var ErrFlatpak = errors.New("Flatpak is not supported in 0.2: set slicer_path to a native build or an AppImage")

// Detect picks the slicer: the configured path when set (and it must exist), else the PATH names, an AppImage
// in ~/Applications or ~, the macOS and Windows install locations, then the Flatpak. A path never comes from Claude.
func Detect(explicit string, pr Probe) (Binary, error) {
	if explicit != "" {
		if !pr.IsFile(explicit) {
			return Binary{}, fmt.Errorf("slicer_path does not point to a file")
		}
		return Binary{Path: explicit, Kind: "native"}, nil
	}
	for _, n := range []string{"bambustudio", "bambu-studio", "BambuStudio"} {
		if p, err := pr.LookPath(n); err == nil {
			return Binary{Path: p, Kind: "native"}, nil
		}
	}
	for _, pat := range []string{
		filepath.Join(pr.Home, "Applications", "*[Bb]ambu*[Ss]tudio*.AppImage"),
		filepath.Join(pr.Home, "*[Bb]ambu*[Ss]tudio*.AppImage"),
	} {
		if m, _ := pr.Glob(pat); len(m) > 0 {
			return Binary{Path: m[len(m)-1], Kind: "appimage"}, nil
		}
	}
	switch pr.GOOS {
	case "darwin":
		if p := "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"; pr.IsFile(p) {
			return Binary{Path: p, Kind: "native"}, nil
		}
	case "windows":
		if p := `C:\Program Files\Bambu Studio\bambu-studio.exe`; pr.IsFile(p) {
			return Binary{Path: p, Kind: "native"}, nil
		}
	}
	if pr.FlatpakInfo != nil && pr.FlatpakInfo() {
		return Binary{}, ErrFlatpak
	}
	return Binary{}, ErrNoSlicer
}
