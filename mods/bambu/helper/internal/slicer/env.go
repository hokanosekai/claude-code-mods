package slicer

import (
	"runtime"
	"sort"
	"strings"
)

var keepUnix = map[string]bool{"PATH": true, "LANG": true, "LC_ALL": true, "LC_CTYPE": true, "TZ": true}
var keepWindows = map[string]bool{"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "SYSTEMDRIVE": true, "TEMP": true, "TMP": true}

// MinimalEnv builds the slicer's whole environment from the parent's: an allow-list of names, and HOME (and the
// Windows equivalents) pointed at a scratch folder of the job. Nothing else is inherited, so the access code,
// the serial and any API key of the parent never reach the slicer. No display variable is passed: with
// --skip-useless-pick the CLI needs none.
func MinimalEnv(parent []string, home string) []string {
	return minimalEnv(parent, home, runtime.GOOS)
}

func minimalEnv(parent []string, home, goos string) []string {
	keep, fold := keepUnix, false
	if goos == "windows" {
		keep, fold = keepWindows, true
	}
	out := []string{"HOME=" + home}
	if goos == "windows" {
		out = append(out, "USERPROFILE="+home, "APPDATA="+home, "LOCALAPPDATA="+home)
	}
	for _, kv := range parent {
		name, val, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		if fold {
			name = strings.ToUpper(name)
		}
		if keep[name] {
			out = append(out, name+"="+val)
		}
	}
	sort.Strings(out)
	return out
}
