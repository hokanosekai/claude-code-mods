package actions

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/threemf"
)

type printJob struct {
	slice   jobs.Slice
	plate   int
	mapping []int
	useAMS  bool
	name    string
}

// preparePrint resolves what bambu_print may send: a registered slice and nothing else. A staged external 3MF is
// only accepted when the caller says so (the mod does, for a command the user typed, never for a tool of Claude).
func (m *Manager) preparePrint(params json.RawMessage) (*pending, map[string]any, error) {
	var in struct {
		SliceID       string `json:"sliceId"`
		Plate         int    `json:"plate"`
		AMSMapping    []int  `json:"amsMapping"`
		UseAMS        bool   `json:"useAms"`
		Name          string `json:"name"`
		AllowExternal bool   `json:"allowExternal"`
	}
	if err := rpc.Decode(params, &in); err != nil {
		return nil, nil, err
	}
	s, ok := m.cfg.Slices.Slice(in.SliceID)
	if !ok {
		return nil, nil, rpc.Errf("unknown_slice", "no such slice: the registry is lost when the helper restarts")
	}
	if s.External && !in.AllowExternal {
		return nil, nil, rpc.Errf("external_refused", "this file was not sliced here: only the user can print it")
	}
	if in.Plate < 1 || in.Plate > 999 {
		return nil, nil, bad("plate is 1 or more")
	}
	insp, err := threemf.InspectFile(s.Path, threemf.DefaultLimits)
	if err != nil {
		return nil, nil, rpc.Errf("source_refused", "%s", safefile.Reason(err, s.Path))
	}
	sliced := false
	for _, p := range insp.Plates {
		if p.Index == in.Plate && p.Sliced {
			sliced = true
		}
	}
	if !sliced {
		return nil, nil, rpc.Errf("plate_unsliced", "plate %d does not exist or has no G-code", in.Plate)
	}
	if err := checkStartGcode(s, in.Plate, in.UseAMS); err != nil {
		return nil, nil, err
	}
	if len(insp.Filaments) > 0 && len(in.AMSMapping) > len(insp.Filaments) {
		return nil, nil, bad("amsMapping has %d entries for %d filaments", len(in.AMSMapping), len(insp.Filaments))
	}
	if in.UseAMS {
		for _, g := range in.AMSMapping {
			if g == 254 || g == -1 {
				continue
			}
			if err := m.checkLiveSlot(g); err != nil {
				return nil, nil, err
			}
		}
	}
	if _, err := commands.StartPrint("1", commands.PrintParams{Plate: in.Plate, FileName: "a.3mf", SubtaskName: subtaskName(in.Name), UseAMS: in.UseAMS, AMSMapping: in.AMSMapping}); err != nil {
		return nil, nil, bad("%v", err)
	}
	now, err := hashStaged(s.Path)
	if err != nil {
		return nil, nil, rpc.Errf("source_refused", "%s", safefile.Reason(err, s.Path))
	}
	if now != s.SHA256 {
		return nil, nil, rpc.Errf("file_changed", "the file changed since it was registered")
	}
	job := &printJob{slice: s, plate: in.Plate, mapping: in.AMSMapping, useAMS: in.UseAMS, name: subtaskName(in.Name)}
	return &pending{kind: commands.Print, print: job}, map[string]any{
		"sliceId": s.ID, "sha256": s.SHA256, "plate": in.Plate, "external": s.External, "useAms": in.UseAMS, "amsMapping": in.AMSMapping,
		"subtask": job.name,
	}, nil
}

// hashStaged hashes a registered file with the same size limit runPrint applies: a file too big to be sent is refused
// at prepare, before the user is asked.
func hashStaged(path string) (string, error) {
	f, _, err := safefile.OpenRegular(path, jobs.MaxStaged)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// startPrint runs the upload and the project_file in the background and returns the print id at once.
func (m *Manager) startPrint(j *printJob) (string, error) {
	m.mu.Lock()
	if m.printing {
		m.mu.Unlock()
		return "", rpc.Errf("print_busy", "a print is already being sent")
	}
	m.printing = true
	m.wg.Add(1)
	m.mu.Unlock()
	id := "p_" + randHex(6)
	go func() {
		defer m.wg.Done()
		defer func() {
			m.mu.Lock()
			m.printing = false
			m.mu.Unlock()
		}()
		defer func() {
			if r := recover(); r != nil {
				m.cfg.Log("print job panicked")
				// It may have panicked after project_file went out: the state is unknown, not "nothing started".
				m.cfg.Emit(PrintEvent{PrintID: id, Phase: "failed", Error: &Err{"state_unknown", "internal error: project_file may have been sent, check the printer"}})
			}
		}()
		m.runPrint(id, j)
	}()
	return id, nil
}

func (m *Manager) fail(id, code, msg string) {
	m.cfg.Emit(PrintEvent{PrintID: id, Phase: "failed", Error: &Err{code, msg}})
}

// notReady turns the gateway's verdict on the printer state into a print failure. It reports whether it failed.
func (m *Manager) notReady(id, when string) bool {
	err := m.cfg.Sender.ReadyToPrint()
	switch {
	case err == nil:
		return false
	case errors.Is(err, bridge.ErrBusy):
		m.fail(id, "printer_busy", "the printer is not idle ("+when+"): nothing was started")
	case errors.Is(err, bridge.ErrPrinterError):
		m.fail(id, "printer_error", "the printer reports an error ("+when+"): nothing was started")
	default:
		m.fail(id, "offline", "the printer is not connected ("+when+"): nothing was started")
	}
	return true
}

// runPrint: hash the file, upload it, hash again what was sent, and only then publish project_file. Any mismatch
// or failure ends here with nothing published: the printer never learns of a job that did not match what was confirmed.
// The first hash is kept on purpose: without it a file changed after the confirmation would be uploaded to the printer
// before the tee hash caught it. It reads the open descriptor, which the upload then rewinds to read again.
func (m *Manager) runPrint(id string, j *printJob) {
	if m.notReady(id, "before the upload") {
		return
	}
	f, size, err := safefile.OpenRegular(j.slice.Path, jobs.MaxStaged)
	if err != nil {
		m.fail(id, "source_refused", safefile.Reason(err, j.slice.Path))
		return
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		m.fail(id, "source_refused", "cannot read the file")
		return
	}
	if hex.EncodeToString(h.Sum(nil)) != j.slice.SHA256 {
		m.fail(id, "file_changed", "the file changed after you confirmed: nothing was sent")
		return
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		m.fail(id, "source_refused", "cannot read the file")
		return
	}
	name := "bambu-" + randHex(4) + ".3mf"
	sent := sha256.New()
	last := -1
	m.cfg.Emit(PrintEvent{PrintID: id, Phase: "uploading", Percent: 0})
	err = m.cfg.Upload(m.cfg.Ctx, name, io.TeeReader(f, sent), size, func(n int64) {
		pc := 0
		if size > 0 {
			pc = int(n * 100 / size)
		}
		if pc/5 != last/5 && pc < 100 { // an event per 5 percent at most
			last = pc
			m.cfg.Emit(PrintEvent{PrintID: id, Phase: "uploading", Percent: pc})
		}
	})
	if err != nil {
		m.cfg.Log("upload failed: " + uploadKind(err))
		if m.cfg.Ctx.Err() != nil {
			m.fail(id, "cancelled", "the helper is stopping: nothing was started")
		} else {
			m.fail(id, "upload_failed", "the upload to the printer failed: nothing was started")
		}
		return
	}
	if hex.EncodeToString(sent.Sum(nil)) != j.slice.SHA256 {
		m.fail(id, "file_changed", "the file changed while it was sent: nothing was started")
		return
	}
	// The upload takes a while: the printer may have started something else, gone offline or raised an error since.
	if m.notReady(id, "after the upload") {
		return
	}
	m.cfg.Emit(PrintEvent{PrintID: id, Phase: "sending", Percent: 100})
	cmd, err := commands.StartPrint(m.cfg.Sender.NextSeq(), commands.PrintParams{Plate: j.plate, FileName: name, SubtaskName: j.name, UseAMS: j.useAMS, AMSMapping: j.mapping})
	if err != nil {
		m.fail(id, "bad_params", err.Error())
		return
	}
	out, err := m.cfg.Sender.Send(m.cfg.Ctx, cmd)
	switch {
	case errors.Is(err, bridge.ErrOffline):
		m.fail(id, "offline", "the printer is not connected: the file is on it, nothing was started")
	case errors.Is(err, bridge.ErrUnconfirmed):
		m.cfg.Log("send unconfirmed: " + err.Error())
		m.fail(id, "send_unknown", "the start command may have been sent: no answer came, check the printer")
	case err != nil:
		m.cfg.Log("send failed: " + err.Error())
		m.fail(id, "send_failed", "the start command could not be sent: state unknown, check the printer")
	case out.Acked && !out.OK && out.FirmwareRefusal:
		m.fail(id, "refused_by_firmware", "the firmware refused the command: developer mode (LAN-only commands) is probably off on the printer")
	case out.Acked && !out.OK:
		m.fail(id, "printer_refused", "the printer refused to start")
	default:
		m.cfg.Emit(PrintEvent{PrintID: id, Phase: "sent", Percent: 100, Acked: out.Acked})
	}
}

var kindRe = regexp.MustCompile(`^ftps: [A-Za-z ]{1,24}$`)

// uploadKind keeps the stage of an upload error ("ftps: data connect", "ftps: tls") and drops the rest: the
// text of a network error carries the printer's address, which the log must not.
func uploadKind(err error) string {
	s := err.Error()
	if i := strings.Index(s[min(len("ftps: "), len(s)):], ":"); i >= 0 {
		s = s[:i+min(len("ftps: "), len(s))]
	}
	if kindRe.MatchString(s) {
		return s
	}
	return "error"
}

// checkStartGcode refuses a file that would start without loading a filament. A slice made here is always checked
// (at slice time); a staged 3MF only when it is printed from the AMS, then by reading its G-code.
func checkStartGcode(s jobs.Slice, plate int, useAMS bool) error {
	if s.External && !useAMS {
		return nil
	}
	ok := !s.GenericStart
	if s.External {
		var err error
		if ok, err = threemf.StartLoadsFilament(s.Path, plate, threemf.DefaultLimits); err != nil {
			return rpc.Errf("source_refused", "%s", safefile.Reason(err, s.Path))
		}
	}
	if !ok {
		return rpc.Errf("start_gcode_generic", "the G-code does not start with the printer's start G-code (no filament load): slice again")
	}
	return nil
}
