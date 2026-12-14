package jobs

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
)

// MaxStaged is the largest 3MF Stage takes: the printer's own limit is lower, a bigger file is a mistake.
const MaxStaged = 200 << 20

// Stage copies a 3MF the user named into a job folder of its own and registers it as an external slice ("u_<hex>").
// The copy is what gets hashed and, later, uploaded: the original can change afterwards without effect. The 3MF is
// opened once (bounded, links refused) so a file that is not a usable 3MF never gets a registry entry.
func (m *Manager) Stage(path string) (Slice, error) {
	if !filepath.IsAbs(path) || strings.ToLower(filepath.Ext(path)) != ".3mf" {
		return Slice{}, errf("bad_params", "path must be absolute and end in .3mf")
	}
	if m.cfg.DataDir == "" {
		return Slice{}, errf("no_data_dir", "the plugin data folder is unknown")
	}
	id := randHex(8)
	dir := filepath.Join(m.cfg.DataDir, "jobs", id)
	dst := filepath.Join(dir, "staged.3mf")
	sum, _, err := safefile.CopyBounded(path, dst, MaxStaged)
	if err != nil {
		os.RemoveAll(dir)
		return Slice{}, SourceErr(err, path, m.cfg.DataDir)
	}
	in, err := threemf.InspectFile(dst, threemf.DefaultLimits)
	if err != nil {
		os.RemoveAll(dir)
		return Slice{}, SourceErr(err, path, dst, m.cfg.DataDir)
	}
	s := &Slice{ID: "u_" + randHex(6), JobID: id, Path: dst, SHA256: sum, External: true}
	s.Summary.SliceID, s.Summary.SHA256 = s.ID, sum
	if !in.Sliced {
		// Nothing to print: the plates carry no G-code. Registered anyway would only fail later.
		os.RemoveAll(dir)
		return Slice{}, errf("source_refused", "this 3MF is not sliced: slice it in Bambu Studio first")
	}
	m.mu.Lock()
	m.jobs[id] = &Status{JobID: id, State: "done", Percent: 100, Message: "staged"}
	m.order = append(m.order, id)
	m.slices[s.ID] = s
	var drop []string
	for len(m.order) > m.cfg.MaxJobs {
		old := m.order[0]
		if old == m.active {
			break
		}
		m.forgetLocked(old)
		drop = append(drop, old)
	}
	m.mu.Unlock()
	for _, d := range drop {
		os.RemoveAll(filepath.Join(m.cfg.DataDir, "jobs", d))
	}
	return *s, nil
}
