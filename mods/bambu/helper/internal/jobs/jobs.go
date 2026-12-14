// Package jobs runs slicing jobs: one folder per job under the plugin data dir, the source copied in, presets
// flattened in, the slicer run, the result registered under a sliceId. Nothing here writes outside the job folder.
package jobs

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/slicer"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

// Error is a typed failure. It crosses the wire inside a job status, so its JSON names are part of protocol 2.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func errf(code, format string, a ...any) *Error { return &Error{code, fmt.Sprintf(format, a...)} }

type Config struct {
	Ctx        context.Context // the helper's: when it ends, a running slicer is killed (group and all)
	MaxJobs    int             // finished jobs kept in memory and on disk besides the one running; default 32
	DataDir    string          // <CLAUDE_PLUGIN_DATA>
	Scan       func() (*presets.Library, error)
	SlicerPath string
	Probe      slicer.Probe
	Parent     []string // the helper's environment: only an allow-list of it reaches the slicer
	Timeout    time.Duration
	MaxSource  int64
	Now        func() time.Time
	Emit       func(Status) // optional: progress and end of a job
	Log        func(string) // optional: internal detail that must not reach Claude
	Run        func(ctx context.Context, b slicer.Binary, p slicer.Plan, parent []string, progress func(int, string)) (*slicer.Result, error)
}

// StartGenericWarning is the blocking warning of a slice whose G-code never loads a filament: it cannot be sent.
const StartGenericWarning = "start_gcode_generic: the G-code has no filament load (M620 S) before the first layer, the printer's start G-code is missing: slice again"

type Request struct {
	Path      string
	Machine   string
	Filaments []string
	Process   string
	Overrides []presets.Override
	Plate     int
}

type PlateSummary struct {
	Index    int       `json:"index"`
	TimeSec  int       `json:"timeSec"`
	Grams    []float64 `json:"grams"`
	Warnings []string  `json:"warnings"`
}

type Applied struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Reason string `json:"reason"`
}

type Summary struct {
	SliceID   string         `json:"sliceId"`
	SHA256    string         `json:"sha256"`
	Plates    []PlateSummary `json:"plates"`
	Machine   string         `json:"machine"`
	Process   string         `json:"process"`
	Filaments []string       `json:"filaments"`
	Overrides []Applied      `json:"overrides"`
	Warnings  []string       `json:"warnings"`
}

type Status struct {
	JobID   string   `json:"jobId"`
	State   string   `json:"state"` // running, done, failed
	Percent int      `json:"percent"`
	Message string   `json:"message"`
	Error   *Error   `json:"error"`
	Result  *Summary `json:"result"`
}

// Slice is a registry entry: what bambu_print will later be allowed to send.
// External: a 3MF the user named, copied here but never sliced by this helper (its G-code is not verified).
type Slice struct {
	ID, JobID, Path, SHA256 string
	Summary                 Summary
	External                bool
	// GenericStart: a plate's G-code does not load a filament before its first layer (the printer's start G-code
	// is missing). Such a slice is never sent.
	GenericStart bool
}

type Manager struct {
	cfg    Config
	mu     sync.Mutex
	jobs   map[string]*Status
	order  []string // job ids, oldest first
	slices map[string]*Slice
	active string // job id running now
	lastAt time.Time
	wg     sync.WaitGroup
}

func New(cfg Config) *Manager {
	if cfg.Timeout == 0 {
		cfg.Timeout = 10 * time.Minute
	}
	if cfg.MaxSource == 0 {
		cfg.MaxSource = 200 << 20
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Run == nil {
		cfg.Run = slicer.Run
	}
	if cfg.Ctx == nil {
		cfg.Ctx = context.Background()
	}
	if cfg.MaxJobs <= 0 {
		cfg.MaxJobs = 32
	}
	m := &Manager{cfg: cfg, jobs: map[string]*Status{}, slices: map[string]*Slice{}}
	if cfg.DataDir != "" {
		m.purge(maxAge)
		m.trim(cfg.MaxJobs)
	}
	return m
}

// maxAge is how long a finished job's folder is kept.
const maxAge = 7 * 24 * time.Hour

// Limits of one request.
const (
	MaxFilaments = 16
	MaxOverrides = 20
)

// Wait returns when the running job, if any, is over (after the helper's context ended it is being killed), or after d.
func (m *Manager) Wait(d time.Duration) {
	done := make(chan struct{})
	go func() { m.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(d):
	}
}

var sources = map[string]bool{".stl": true, ".obj": true, ".3mf": true, ".step": true, ".stp": true}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// Start validates what is cheap (parameters, the slicer, the override whitelist), reserves the one job slot and
// returns its id. Everything that reads the disk (the Studio presets, the source copy and its hash) happens in the job,
// so a 200 MiB source never holds up the request: its failures arrive through Status.
func (m *Manager) Start(req Request) (string, error) {
	ext := strings.ToLower(filepath.Ext(req.Path))
	if !filepath.IsAbs(req.Path) || !sources[ext] {
		return "", errf("bad_params", "path must be absolute and end in .stl, .obj, .3mf, .step or .stp")
	}
	if req.Plate < 0 || req.Plate > 999 || len(req.Filaments) < 1 || len(req.Filaments) > MaxFilaments || req.Machine == "" || req.Process == "" {
		return "", errf("bad_params", "machine, process, 1 to %d filaments and a plate from 0 are required", MaxFilaments)
	}
	if len(req.Overrides) > MaxOverrides {
		return "", errf("bad_params", "at most %d overrides", MaxOverrides)
	}
	isProject := ext == ".3mf"
	if !isProject && len(req.Filaments) > 1 {
		return "", errf("bad_params", "a bare model takes one filament: use a 3MF for several colors")
	}
	if !isProject {
		req.Plate = 0
	}
	if m.cfg.DataDir == "" {
		return "", errf("no_data_dir", "the plugin data folder is unknown")
	}
	bin, err := slicer.Detect(m.cfg.SlicerPath, m.cfg.Probe)
	if err != nil {
		return "", errf("no_slicer", "%v", err)
	}
	if err := presets.Check(req.Overrides); err != nil {
		oe := err.(*presets.OverrideError)
		return "", errf("override_refused", "%s: %s", oe.Key, oe.Msg)
	}

	m.mu.Lock()
	if m.active != "" {
		m.mu.Unlock()
		return "", errf("busy", "a slice is already running")
	}
	id := randHex(8)
	m.active = id
	m.jobs[id] = &Status{JobID: id, State: "running", Message: "preparing"}
	m.order = append(m.order, id)
	m.wg.Add(1)
	m.mu.Unlock()

	go func() {
		defer m.wg.Done()
		// A panic (a hostile 3MF in a parser, say) fails this job with a fixed message and frees the slot: it never
		// takes the helper down. The slicer is already dead or is killed when run's context ends on the way out.
		defer func() {
			if r := recover(); r != nil {
				if m.cfg.Log != nil {
					m.cfg.Log(fmt.Sprintf("slice job %s panicked: %v", id, r))
				}
				m.mu.Lock()
				st := m.jobs[id]
				finished := st != nil && st.State != "running"
				m.mu.Unlock()
				if !finished {
					m.finish(id, &Status{JobID: id, State: "failed", Error: errf("internal", "internal error")})
				}
			}
		}()
		m.job(id, bin, req, ext, isProject)
	}()
	return id, nil
}

// SourceErr maps a failure to read or copy the source to a typed error with no path in it.
func SourceErr(err error, paths ...string) *Error {
	return errf("source_refused", "%s", safefile.Reason(err, paths...))
}

// job is the whole of a job after Start: presets, source copy, slicer, result.
func (m *Manager) job(id string, bin slicer.Binary, req Request, ext string, isProject bool) {
	fail := func(e *Error) { m.finish(id, &Status{JobID: id, State: "failed", Error: e}) }
	dir := filepath.Join(m.cfg.DataDir, "jobs", id)
	keep := false
	defer func() {
		if !keep {
			os.RemoveAll(dir)
		}
	}()

	lib, err := m.cfg.Scan()
	if err != nil {
		fail(errf("no_studio_dir", "cannot read the Bambu Studio folder"))
		return
	}
	flat := func(k presets.Kind, name string) (*presets.Flat, *Error) {
		f, err := lib.Flatten(k, name)
		if err != nil {
			return nil, errf("unknown_preset", "%s preset %q: %v", k, untrusted.Clean(name, 80), err)
		}
		return f, nil
	}
	machine, perr := flat(presets.Machine, req.Machine)
	if perr != nil {
		fail(perr)
		return
	}
	process, perr := flat(presets.Process, req.Process)
	if perr != nil {
		fail(perr)
		return
	}
	var fils []*presets.Flat
	for _, n := range req.Filaments {
		f, perr := flat(presets.Filament, n)
		if perr != nil {
			fail(perr)
			return
		}
		fils = append(fils, f)
	}
	applied, err := presets.Apply(process, fils, req.Overrides)
	if err != nil {
		oe := err.(*presets.OverrideError)
		fail(errf("override_refused", "%s: %s", oe.Key, oe.Msg))
		return
	}

	src := filepath.Join("src", "model"+ext)
	if _, _, err := safefile.CopyBounded(req.Path, filepath.Join(dir, src), m.cfg.MaxSource); err != nil {
		fail(SourceErr(err, req.Path, dir))
		return
	}
	if isProject {
		a, err := threemf.Open(filepath.Join(dir, src), threemf.DefaultLimits)
		if err != nil {
			fail(SourceErr(err, req.Path, dir))
			return
		}
		a.Close()
	}
	plan := slicer.Plan{Dir: dir, DataDir: filepath.Join(dir, "datadir"), OutDir: filepath.Join(dir, "out"), Source: src,
		Plate: req.Plate, Machine: "machine.json", Process: "process.json", Export: "out.3mf", Pipe: filepath.Join(dir, "progress")}
	write := func(name string, f *presets.Flat) error {
		b, err := f.SlicerJSON()
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, name), b, 0o600)
	}
	werr := write(plan.Machine, machine)
	if werr == nil {
		werr = write(plan.Process, process)
	}
	for i, f := range fils {
		if werr != nil {
			break
		}
		name := fmt.Sprintf("filament%d.json", i+1)
		werr = write(name, f)
		plan.Filaments = append(plan.Filaments, name)
	}
	if werr != nil {
		fail(errf("internal", "cannot write the job files"))
		return
	}
	keep = true // from here the folder is the job's record: a failure keeps it for diagnosis
	m.run(id, bin, plan, machine, process, fils, applied)
}

// noPath cleans text that comes from the slicer and hides the job and data folders: an error never names a path.
func noPath(msg string, paths ...string) string {
	if home, err := os.UserHomeDir(); err == nil {
		paths = append(paths, home)
	}
	sort.Slice(paths, func(i, j int) bool { return len(paths[i]) > len(paths[j]) }) // the longest first: a binary under HOME
	for _, p := range paths {
		if p != "" {
			msg = strings.ReplaceAll(msg, p, "<path>")
		}
	}
	return untrusted.Clean(msg, 300)
}

func asError(err error) *Error {
	if e, ok := err.(*Error); ok {
		return e
	}
	return errf("internal", "%v", err)
}

func (m *Manager) progress(id string) func(int, string) {
	return func(pct int, msg string) {
		m.mu.Lock()
		st := m.jobs[id]
		if st == nil || st.State != "running" { // a late callback never touches a finished or forgotten job
			m.mu.Unlock()
			return
		}
		st.Percent, st.Message = pct, msg
		due := m.cfg.Now().Sub(m.lastAt) >= time.Second
		if due {
			m.lastAt = m.cfg.Now()
		}
		snap := *st
		m.mu.Unlock()
		if due && m.cfg.Emit != nil {
			m.cfg.Emit(snap)
		}
	}
}

func (m *Manager) finish(id string, st *Status) {
	m.mu.Lock()
	m.jobs[id] = st
	if m.active == id {
		m.active = ""
	}
	// Bounded memory and disk: the oldest finished jobs beyond MaxJobs go, with their registered slices.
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
	if m.cfg.Emit != nil {
		m.cfg.Emit(*st)
	}
}

// forgetLocked drops a job and the slices it registered: a registry entry must never outlive its file.
func (m *Manager) forgetLocked(id string) {
	delete(m.jobs, id)
	for sid, s := range m.slices {
		if s.JobID == id {
			delete(m.slices, sid)
		}
	}
	for i, o := range m.order {
		if o == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
}

func (m *Manager) run(id string, bin slicer.Binary, plan slicer.Plan, machine, process *presets.Flat, fils []*presets.Flat, applied []presets.Applied) {
	ctx, cancel := context.WithTimeout(m.cfg.Ctx, m.cfg.Timeout)
	defer cancel()
	fail := func(code, format string, a ...any) {
		m.finish(id, &Status{JobID: id, State: "failed", Error: errf(code, format, a...)})
	}

	res, err := m.cfg.Run(ctx, bin, plan, m.cfg.Parent, m.progress(id))
	switch {
	case m.cfg.Ctx.Err() != nil:
		fail("cancelled", "the helper is stopping")
		return
	case ctx.Err() == context.DeadlineExceeded:
		fail("slicer_timeout", "the slicer ran over %s and was stopped", m.cfg.Timeout)
		return
	case err != nil:
		fail("slicer_failed", "%s", noPath(err.Error(), plan.Dir, m.cfg.DataDir, bin.Path))
		return
	case res.Code != 0:
		fail("slicer_refused", "%s (code %d)", noPath(res.Message, plan.Dir, m.cfg.DataDir, bin.Path), res.Code)
		return
	}
	out := filepath.Join(plan.OutDir, plan.Export)
	in, err := threemf.InspectFile(out, threemf.DefaultLimits)
	if err != nil || !in.Sliced {
		fail("no_export", "the slicer ran but its 3MF has no G-code")
		return
	}
	sum, err := safefile.SHA256File(out)
	if err != nil {
		fail("no_export", "cannot hash the exported 3MF")
		return
	}
	s := &Summary{SliceID: "s_" + randHex(6), SHA256: sum, Machine: machine.Name, Process: process.Name, Overrides: []Applied{}, Warnings: []string{}, Plates: []PlateSummary{}}
	for _, f := range fils {
		s.Filaments = append(s.Filaments, f.Name)
	}
	for _, a := range applied {
		s.Overrides = append(s.Overrides, Applied{Key: a.Key, Value: a.Value, Reason: untrusted.Clean(a.Reason, 200)})
	}
	zero := len(res.Plates) > 0
	for _, p := range res.Plates {
		ps := PlateSummary{Index: p.Index, TimeSec: p.TimeSec, Grams: p.Grams, Warnings: []string{}}
		if p.Warning != "" {
			ps.Warnings = append(ps.Warnings, p.Warning)
		}
		for _, g := range p.Grams {
			if g > 0 {
				zero = false
			}
		}
		s.Plates = append(s.Plates, ps)
	}
	if zero {
		s.Warnings = append(s.Warnings, "grams are 0: the filament density is unknown, weights are not reliable")
	}
	generic := false
	for _, p := range in.Plates {
		if !p.Sliced {
			continue
		}
		if ok, err := threemf.StartLoadsFilament(out, p.Index, threemf.DefaultLimits); err != nil || !ok {
			generic = true
		}
	}
	if generic {
		s.Warnings = append(s.Warnings, StartGenericWarning)
	}
	m.mu.Lock()
	m.slices[s.SliceID] = &Slice{ID: s.SliceID, JobID: id, Path: out, SHA256: sum, Summary: *s, GenericStart: generic}
	m.mu.Unlock()
	m.finish(id, &Status{JobID: id, State: "done", Percent: 100, Message: "done", Result: s})
}

func (m *Manager) Status(id string) (Status, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.jobs[id]
	if !ok {
		return Status{}, errf("unknown_job", "no such job (the registry is lost when the helper restarts)")
	}
	return *st, nil
}

// Slice returns a registered slice. Plan C sends only these.
func (m *Manager) Slice(id string) (Slice, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.slices[id]
	if !ok {
		return Slice{}, false
	}
	return *s, true
}

var jobDir = regexp.MustCompile(`^[0-9a-f]{16}$`)

// trim keeps the max newest job folders and removes the older ones: folders left by earlier helper runs are not in
// the registry, so only this bounds the disk when they pile up faster than the age limit.
func (m *Manager) trim(max int) {
	root := filepath.Join(m.cfg.DataDir, "jobs")
	es, err := os.ReadDir(root)
	if err != nil {
		return
	}
	type dir struct {
		name string
		at   time.Time
	}
	var all []dir
	for _, e := range es {
		if !jobDir.MatchString(e.Name()) {
			continue
		}
		if info, err := os.Lstat(filepath.Join(root, e.Name())); err == nil && info.IsDir() {
			all = append(all, dir{e.Name(), info.ModTime()})
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at.After(all[j].at) })
	for i := max; i < len(all); i++ {
		os.RemoveAll(filepath.Join(root, all[i].name))
	}
}

// purge removes job folders older than maxAge. Only folders named like a job id are touched, and a link is
// removed as a link, never followed.
func (m *Manager) purge(maxAge time.Duration) int {
	root := filepath.Join(m.cfg.DataDir, "jobs")
	es, err := os.ReadDir(root)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range es {
		if !jobDir.MatchString(e.Name()) {
			continue
		}
		info, err := os.Lstat(filepath.Join(root, e.Name()))
		if err != nil || m.cfg.Now().Sub(info.ModTime()) < maxAge {
			continue
		}
		m.mu.Lock()
		busy := m.active == e.Name()
		m.mu.Unlock()
		if !busy && os.RemoveAll(filepath.Join(root, e.Name())) == nil {
			m.mu.Lock()
			m.forgetLocked(e.Name())
			m.mu.Unlock()
			n++
		}
	}
	return n
}
