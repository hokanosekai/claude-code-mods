//go:build realstudio

package threemf

import (
	"os"
	"testing"
)

// BAMBU_REAL_3MF=/path/to/a/project-saved-by-Bambu-Studio.3mf go test -tags realstudio -run Real -v ./internal/threemf
func TestRealProjectInspects(t *testing.T) {
	p := os.Getenv("BAMBU_REAL_3MF")
	if p == "" {
		t.Skip("BAMBU_REAL_3MF not set")
	}
	in, err := InspectFile(p, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	if len(in.Plates) == 0 || len(in.Filaments) == 0 {
		t.Fatalf("a Studio project must have plates and filaments: %+v", in)
	}
	t.Logf("application=%q sliced=%v plates=%d filaments=%d model=%q nozzle=%q warnings=%v", in.Application, in.Sliced, len(in.Plates), len(in.Filaments), in.Model, in.Nozzle, in.Warnings)
	for _, f := range in.Filaments {
		t.Logf("filament %d %s %s", f.ID, f.Type, f.Color)
	}
}
