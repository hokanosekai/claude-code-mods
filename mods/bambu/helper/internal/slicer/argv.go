package slicer

import (
	"strconv"
	"strings"
)

// Plan is everything one run needs. Settings files are named relative to Dir (the slicer's working directory):
// the `;` that joins them can then never come from a folder name.
type Plan struct {
	Dir       string   // job folder: working directory of the slicer
	DataDir   string   // --datadir, absolute: Studio writes its settings here, never in the user's folder
	OutDir    string   // --outputdir, absolute
	Source    string   // the job's own copy of the model, relative to Dir
	Plate     int      // 0 slices every plate (always 0 for a bare STL or OBJ)
	Machine   string   // flattened machine preset file, relative to Dir
	Process   string   // flattened process preset file, relative to Dir
	Filaments []string // flattened filament preset files, relative to Dir
	Export    string   // file name of the exported 3MF, relative to OutDir
	Pipe      string   // absolute path of a FIFO for progress, "" for none
}

// Argv builds the whole command line. Claude never contributes a token to it: every value is a job path
// or a number the helper made. --skip-useless-pick spares the pick images, the only step that needs an OpenGL context.
func (b Binary) Argv(p Plan) []string {
	a := []string{b.Path}
	a = append(a,
		"--datadir", p.DataDir,
		"--slice", strconv.Itoa(p.Plate),
		"--skip-useless-pick",
		"--load-settings", p.Machine+";"+p.Process,
		"--load-filaments", strings.Join(p.Filaments, ";"),
		"--export-3mf", p.Export,
		"--outputdir", p.OutDir,
	)
	if p.Pipe != "" {
		a = append(a, "--pipe", p.Pipe)
	}
	return append(a, p.Source)
}
