package actions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

const sliced3mf = "../threemf/testdata/ok_two_filaments.3mf"

// sender records every command and answers with a scripted outcome.
type sender struct {
	mu   sync.Mutex
	sent []commands.Command
	out  bridge.Outcome
	err  error
	n    int
	// ready is what ReadyToPrint says; readyFn, when set, takes precedence (a state that changes over time).
	ready   error
	readyFn func() error
}

func (s *sender) ReadyToPrint() error {
	if s.readyFn != nil {
		return s.readyFn()
	}
	return s.ready
}

func (s *sender) NextSeq() string { s.n++; return string(rune('0'+s.n%10)) + "001" }
func (s *sender) Send(_ context.Context, c commands.Command) (bridge.Outcome, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sent = append(s.sent, c)
	return s.out, s.err
}
func (s *sender) count() int { s.mu.Lock(); defer s.mu.Unlock(); return len(s.sent) }

type slices map[string]jobs.Slice

func (s slices) Slice(id string) (jobs.Slice, bool) { v, ok := s[id]; return v, ok }

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

// studio writes a tiny Bambu Studio folder with one user filament preset.
func studio(t *testing.T) func() (*presets.Library, error) {
	t.Helper()
	d := t.TempDir()
	dir := filepath.Join(d, "user", "10000001", "filament")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"name":"Test PLA","from":"User","filament_id":"GFT01","filament_type":["PLA"],"nozzle_temperature_range_low":["190"],"nozzle_temperature_range_high":["240"],"default_filament_colour":["#0A2989"],"instantiation":"true"}`
	if err := os.WriteFile(filepath.Join(dir, "Test PLA.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return func() (*presets.Library, error) { return presets.Scan(d, presets.DefaultLimits) }
}

type rig struct {
	m      *Manager
	s      *sender
	clk    *clock
	events []PrintEvent
	mu     sync.Mutex
	up     []string
}

func newRig(t *testing.T, reg slices, upload Uploader) *rig {
	t.Helper()
	r := &rig{s: &sender{out: bridge.Outcome{Acked: true, OK: true}}, clk: &clock{t: time.Unix(1_800_000_000, 0)}}
	if upload == nil {
		upload = func(_ context.Context, name string, rd io.Reader, size int64, progress func(int64)) error {
			r.mu.Lock()
			r.up = append(r.up, name)
			r.mu.Unlock()
			n, err := io.Copy(io.Discard, rd)
			progress(n)
			return err
		}
	}
	r.m = New(Config{
		Sender: r.s, Slices: reg, Library: studio(t), Upload: upload, Now: r.clk.now,
		Emit: func(e PrintEvent) { r.mu.Lock(); r.events = append(r.events, e); r.mu.Unlock() },
	})
	return r
}

func (r *rig) phases() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, e := range r.events {
		out = append(out, e.Phase)
	}
	return out
}

func code(err error) string {
	var e *rpc.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func prep(t *testing.T, r *rig, kind, params string) Prepared {
	t.Helper()
	p, err := r.m.Prepare(kind, json.RawMessage(params))
	if err != nil {
		t.Fatalf("prepare %s: %v", kind, err)
	}
	return p
}

func TestNothingIsSentBeforeCommit(t *testing.T) {
	r := newRig(t, nil, nil)
	for _, k := range []string{"pause", "resume", "stop"} {
		p := prep(t, r, k, `{}`)
		if r.s.count() != 0 {
			t.Fatalf("%s: prepare must not publish", k)
		}
		r.m.Cancel(p.Token)
	}
	p := prep(t, r, "temp", `{"target":"nozzle","celsius":220}`)
	r.m.Cancel(p.Token)
	if r.s.count() != 0 {
		t.Fatal("cancel must not publish")
	}
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "no_pending" {
		t.Fatalf("a cancelled action cannot be committed: %v", err)
	}
	if r.s.count() != 0 {
		t.Fatal("still nothing")
	}
}

func TestCommitSendsExactlyWhatWasPreparedOnce(t *testing.T) {
	r := newRig(t, nil, nil)
	p := prep(t, r, "temp", `{"target":"bed","celsius":60}`)
	res, err := r.m.Commit(context.Background(), p.Token)
	if err != nil || !res.Sent || !res.Acked {
		t.Fatalf("%+v %v", res, err)
	}
	if r.s.count() != 1 || !strings.Contains(string(r.s.sent[0].Payload()), `M140 S60`) {
		t.Fatalf("%v", r.s.sent)
	}
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "no_pending" {
		t.Fatalf("a token is single use: %v", err)
	}
	if _, err := r.m.Commit(context.Background(), "forged"); code(err) != "no_pending" {
		t.Fatalf("%v", err)
	}
	if r.s.count() != 1 {
		t.Fatal("no second send")
	}
}

func TestOnePendingActionAtATimeAndItExpires(t *testing.T) {
	r := newRig(t, nil, nil)
	p := prep(t, r, "stop", `{}`)
	if _, err := r.m.Prepare("pause", nil); code(err) != "action_busy" {
		t.Fatalf("a second confirmation must be refused: %v", err)
	}
	r.clk.t = r.clk.t.Add(11 * time.Minute)
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "expired" {
		t.Fatalf("an old confirmation must not send: %v", err)
	}
	prep(t, r, "pause", `{}`) // the slot is free again
	if r.s.count() != 0 {
		t.Fatal("nothing sent")
	}
}

func TestTemperatureBoundsAreEnforcedAtPrepare(t *testing.T) {
	r := newRig(t, nil, nil)
	for _, c := range []string{
		`{"target":"nozzle","celsius":301}`, `{"target":"bed","celsius":111}`, `{"target":"nozzle","celsius":-5}`,
		`{"target":"chamber","celsius":30}`, `{"target":"nozzle"}`,
		`{"target":"nozzle","celsius":260,"filamentId":"GFT01"}`, // above the preset's 240
		`{"target":"nozzle","celsius":150,"filamentId":"GFT01"}`, // below its 190
	} {
		if _, err := r.m.Prepare("temp", json.RawMessage(c)); err == nil {
			t.Errorf("%s must be refused", c)
		}
	}
	p := prep(t, r, "temp", `{"target":"nozzle","celsius":230,"filamentId":"GFT01"}`)
	b := p.Summary["bound"].(commands.Bound)
	if b.Source != "preset" || b.Lo != 190 || b.Hi != 240 {
		t.Fatalf("the recap must show the preset range: %+v", b)
	}
	r.m.Cancel(p.Token)
	p = prep(t, r, "temp", `{"target":"nozzle","celsius":280}`)
	if p.Summary["bound"].(commands.Bound).Source != "hard" {
		t.Fatal("without a known filament only the hard limits apply, and the recap says so")
	}
}

func TestSlotSettingComesFromThePreset(t *testing.T) {
	r := newRig(t, nil, nil)
	p := prep(t, r, "ams_slot", `{"slot":1,"filamentPreset":"Test PLA"}`)
	if p.Summary["trayInfoIdx"] != "GFT01" || p.Summary["color"] != "0A2989FF" || p.Summary["tempMin"] != 190 || p.Summary["tempMax"] != 240 {
		t.Fatalf("%v", p.Summary)
	}
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err)
	}
	pl := string(r.s.sent[0].Payload())
	if !strings.Contains(pl, `"ams_id":0`) || !strings.Contains(pl, `"tray_id":1`) || !strings.Contains(pl, `"tray_info_idx":"GFT01"`) {
		t.Fatal(pl)
	}
	for _, c := range []string{`{"slot":1,"filamentPreset":"Nope"}`, `{"slot":130,"filamentPreset":"Test PLA"}`, `{"slot":1,"filamentPreset":"Test PLA","color":"red"}`, `{"filamentPreset":"Test PLA"}`} {
		if _, err := r.m.Prepare("ams_slot", json.RawMessage(c)); err == nil {
			t.Errorf("%s must be refused", c)
		}
	}
}

func TestPrinterAndFirmwareRefusalsAreTyped(t *testing.T) {
	r := newRig(t, nil, nil)
	r.s.out = bridge.Outcome{Acked: true, OK: false, FirmwareRefusal: true}
	p := prep(t, r, "stop", `{}`)
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "refused_by_firmware" {
		t.Fatalf("%v", err)
	}
	r.s.out = bridge.Outcome{Acked: true, OK: false}
	p = prep(t, r, "stop", `{}`)
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "printer_refused" {
		t.Fatalf("%v", err)
	}
	r.s.out, r.s.err = bridge.Outcome{}, bridge.ErrOffline
	p = prep(t, r, "stop", `{}`)
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "offline" {
		t.Fatalf("%v", err)
	}
	r.s.err = nil
	p = prep(t, r, "resume", `{}`)
	res, err := r.m.Commit(context.Background(), p.Token)
	if err != nil || res.Acked || !res.Sent {
		t.Fatalf("sent but not confirmed is not an error: %+v %v", res, err)
	}
}

// registered copies the fixture into a job-like folder and registers it, as the slicer or Stage would.
func registered(t *testing.T) (slices, jobs.Slice) {
	t.Helper()
	raw, err := os.ReadFile(sliced3mf)
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "out.3mf")
	if err := os.WriteFile(p, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	m := jobs.New(jobs.Config{DataDir: t.TempDir()})
	s, err := m.Stage(p)
	if err != nil {
		t.Fatal(err)
	}
	own := s
	own.ID, own.External = "s_0123456789ab", false // a slice of this helper, as the slicer registers it
	return slices{own.ID: own, s.ID: s}, own
}

func TestPrintUploadsThenSendsProjectFile(t *testing.T) {
	reg, own := registered(t)
	r := newRig(t, reg, nil)
	p := prep(t, r, "print", `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1],"useAms":true,"name":"cube <b>"}`)
	if p.Summary["sha256"] != own.SHA256 || p.Summary["subtask"] != "cube _b_" {
		t.Fatalf("%v", p.Summary)
	}
	if r.s.count() != 0 {
		t.Fatal("nothing before commit")
	}
	res, err := r.m.Commit(context.Background(), p.Token)
	if err != nil || !strings.HasPrefix(res.PrintID, "p_") {
		t.Fatalf("%+v %v", res, err)
	}
	r.m.Wait(5 * time.Second)
	ph := r.phases()
	if ph[0] != "uploading" || ph[len(ph)-1] != "sent" || r.s.count() != 1 {
		t.Fatalf("%v sent=%d", ph, r.s.count())
	}
	pl := string(r.s.sent[0].Payload())
	if !strings.Contains(pl, `"command":"project_file"`) || !strings.Contains(pl, `"ams_mapping":[0,1]`) || !strings.Contains(pl, r.up[0]) {
		t.Fatal(pl)
	}
}

func TestPrintRefusesWhatIsNotRegisteredOrNotSliced(t *testing.T) {
	reg, _ := registered(t)
	r := newRig(t, reg, nil)
	for c, want := range map[string]string{
		`{"sliceId":"s_ffffffffffff","plate":1}`:                           "unknown_slice",
		`{"sliceId":"/etc/passwd","plate":1}`:                              "unknown_slice",
		`{"sliceId":"s_0123456789ab","plate":9,"amsMapping":[0]}`:          "plate_unsliced",
		`{"sliceId":"s_0123456789ab","plate":0}`:                           "bad_params",
		`{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[300]}`:        "bad_params",
		`{"sliceId":"` + externalID(reg) + `","plate":1,"amsMapping":[0]}`: "external_refused",
	} {
		_, err := r.m.Prepare("print", json.RawMessage(c))
		if code(err) != want {
			t.Errorf("%s: want %s, got %v", c, want, err)
		}
	}
	// The same external file is fine when the caller says the user asked for it.
	p := prep(t, r, "print", `{"sliceId":"`+externalID(reg)+`","plate":1,"amsMapping":[0],"allowExternal":true}`)
	if p.Summary["external"] != true {
		t.Fatalf("%v", p.Summary)
	}
}

func externalID(reg slices) string {
	for id, s := range reg {
		if s.External {
			return id
		}
	}
	return ""
}

func TestPrintRefusesAFileChangedAfterConfirmation(t *testing.T) {
	reg, own := registered(t)
	r := newRig(t, reg, nil)
	p := prep(t, r, "print", `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`)
	if err := os.WriteFile(own.Path, append([]byte("x"), 'y'), 0o600); err != nil { // the user said yes, then the file changed
		t.Fatal(err)
	}
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err) // the job starts; it must fail on its own
	}
	r.m.Wait(5 * time.Second)
	ph := r.phases()
	if ph[len(ph)-1] != "failed" || r.events[len(r.events)-1].Error.Code != "file_changed" {
		t.Fatalf("%v %+v", ph, r.events[len(r.events)-1])
	}
	if r.s.count() != 0 || len(r.up) != 0 {
		t.Fatal("nothing may be uploaded or sent for a file that does not match the confirmation")
	}
}

func TestPrintRefusesWhenWhatWasSentIsNotWhatWasConfirmed(t *testing.T) {
	reg, _ := registered(t)
	// The transfer stops after a few bytes yet reports success: what went over is not the confirmed file.
	short := func(_ context.Context, _ string, rd io.Reader, _ int64, _ func(int64)) error {
		_, err := io.CopyN(io.Discard, rd, 100)
		return err
	}
	r := newRig(t, reg, short)
	p := prep(t, r, "print", `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`)
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err)
	}
	r.m.Wait(5 * time.Second)
	last := r.events[len(r.events)-1]
	if last.Phase != "failed" || last.Error.Code != "file_changed" || r.s.count() != 0 {
		t.Fatalf("%+v sent=%d", last, r.s.count())
	}
}

func TestUploadFailureNeverPublishes(t *testing.T) {
	reg, _ := registered(t)
	r := newRig(t, reg, func(context.Context, string, io.Reader, int64, func(int64)) error {
		return errors.New("tls: handshake failure")
	})
	p := prep(t, r, "print", `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`)
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err)
	}
	r.m.Wait(5 * time.Second)
	last := r.events[len(r.events)-1]
	if last.Phase != "failed" || last.Error.Code != "upload_failed" || r.s.count() != 0 {
		t.Fatalf("%+v sent=%d", last, r.s.count())
	}
	if strings.Contains(last.Error.Message, "tls") {
		t.Fatal("the transport's text stays in the log, not in the event")
	}
}

func TestPrintChecksThePrinterBeforeTheUploadAndBeforeProjectFile(t *testing.T) {
	reg, _ := registered(t)
	prepared := `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`
	last := func(r *rig) PrintEvent { return r.events[len(r.events)-1] }

	// Checkpoint 1: not ready at the start, nothing is uploaded or sent.
	for _, c := range []struct {
		err  error
		code string
	}{{bridge.ErrBusy, "printer_busy"}, {bridge.ErrOffline, "offline"}, {bridge.ErrPrinterError, "printer_error"}} {
		r := newRig(t, reg, nil)
		r.s.ready = c.err
		p := prep(t, r, "print", prepared)
		if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
			t.Fatal(err)
		}
		r.m.Wait(5 * time.Second)
		if e := last(r); e.Phase != "failed" || e.Error.Code != c.code || r.s.count() != 0 || len(r.up) != 0 {
			t.Fatalf("%v: %+v sent=%d uploads=%d", c.err, e, r.s.count(), len(r.up))
		}
	}

	// Checkpoint 2: the printer is ready at the start and busy once the upload is over: the file went, project_file does not.
	r := newRig(t, reg, nil)
	var uploaded atomic.Bool
	r.s.readyFn = func() error {
		if uploaded.Load() {
			return bridge.ErrBusy
		}
		return nil
	}
	r.m.cfg.Upload = func(_ context.Context, name string, rd io.Reader, _ int64, progress func(int64)) error {
		n, err := io.Copy(io.Discard, rd)
		progress(n)
		r.mu.Lock()
		r.up = append(r.up, name)
		r.mu.Unlock()
		uploaded.Store(true) // the state flips while the file is on its way
		return err
	}
	p := prep(t, r, "print", prepared)
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err)
	}
	r.m.Wait(5 * time.Second)
	if e := last(r); e.Phase != "failed" || e.Error.Code != "printer_busy" || r.s.count() != 0 || len(r.up) != 1 {
		t.Fatalf("%+v sent=%d uploads=%d", e, r.s.count(), len(r.up))
	}
}

func TestPrepareRefusesAPrintWhileOneIsBeingSent(t *testing.T) {
	reg, _ := registered(t)
	release := make(chan struct{})
	r := newRig(t, reg, func(_ context.Context, _ string, rd io.Reader, _ int64, progress func(int64)) error {
		<-release
		n, err := io.Copy(io.Discard, rd)
		progress(n)
		return err
	})
	prepared := `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`
	p := prep(t, r, "print", prepared)
	if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
		t.Fatal(err)
	}
	if _, err := r.m.Prepare("print", json.RawMessage(prepared)); code(err) != "print_busy" {
		t.Fatalf("a second print must be refused at prepare: %v", err)
	}
	if _, err := r.m.Prepare("pause", json.RawMessage(`{}`)); err != nil {
		t.Fatalf("other actions are not blocked: %v", err)
	}
	close(release)
	r.m.Wait(5 * time.Second)
}

func TestPrepareRefusesAFileOverTheStagedLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "big.3mf")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, jobs.MaxStaged+1); err != nil { // sparse: no disk is used
		t.Fatal(err)
	}
	if _, err := hashStaged(path); err == nil {
		t.Fatal("a file over MaxStaged must be refused at prepare, like runPrint does")
	}
}

func TestCommitDistinguishesUnconfirmedFromNotSent(t *testing.T) {
	r := newRig(t, nil, nil)
	r.s.err = fmt.Errorf("%w: context canceled", bridge.ErrUnconfirmed)
	p := prep(t, r, "stop", `{}`)
	res, err := r.m.Commit(context.Background(), p.Token)
	if code(err) != "send_unknown" || res != (Result{}) {
		t.Fatalf("%+v %v", res, err)
	}
	r.s.err = errors.New("broken pipe")
	p = prep(t, r, "stop", `{}`)
	if _, err := r.m.Commit(context.Background(), p.Token); code(err) != "send_failed" {
		t.Fatalf("%v", err)
	}
	r.s.err = nil
	r.s.out = bridge.Outcome{Acked: true, OK: false}
	p = prep(t, r, "stop", `{}`)
	if res, err := r.m.Commit(context.Background(), p.Token); code(err) != "printer_refused" || res != (Result{}) {
		t.Fatalf("an error carries no result: %+v %v", res, err)
	}
}

func TestSlotAndMappingAreCheckedAgainstTheLiveAMS(t *testing.T) {
	reg, _ := registered(t)
	r := newRig(t, reg, nil)
	live := []state.AMS{{ID: 0, Slots: []state.Slot{{Local: 0}, {Local: 1}}}}
	ok := true
	r.m.cfg.AMS = func() ([]state.AMS, bool) { return live, ok }
	if _, err := r.m.Prepare("ams_slot", json.RawMessage(`{"slot":1,"filamentPreset":"Test PLA"}`)); err != nil {
		t.Fatalf("a live slot is accepted: %v", err)
	}
	r.m.cur = nil
	for _, c := range []string{`{"slot":2,"filamentPreset":"Test PLA"}`, `{"slot":4,"filamentPreset":"Test PLA"}`, `{"slot":128,"filamentPreset":"Test PLA"}`} {
		if _, err := r.m.Prepare("ams_slot", json.RawMessage(c)); err == nil {
			t.Errorf("%s must be refused", c)
		}
	}
	if _, err := r.m.Prepare("print", json.RawMessage(`{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,3],"useAms":true}`)); code(err) != "bad_params" {
		t.Fatalf("a mapping to a missing tray: %v", err)
	}
	if _, err := r.m.Prepare("print", json.RawMessage(`{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1,0],"useAms":true}`)); code(err) != "bad_params" {
		t.Fatalf("a mapping longer than the plate's filaments: %v", err)
	}
	ok = false
	if _, err := r.m.Prepare("ams_slot", json.RawMessage(`{"slot":1,"filamentPreset":"Test PLA"}`)); code(err) != "offline" {
		t.Fatalf("no live session: %v", err)
	}
}

func TestCancelNeedsTheRightToken(t *testing.T) {
	r := newRig(t, nil, nil)
	p := prep(t, r, "stop", `{}`)
	r.m.Cancel("")
	r.m.Cancel(p.Token + "x")
	if r.m.cur == nil {
		t.Fatal("a wrong token cancelled the action")
	}
	r.m.Cancel(p.Token)
	if r.m.cur != nil {
		t.Fatal("the right token did not cancel")
	}
}

func TestUploadFailureLogHasNoAddress(t *testing.T) {
	reg, _ := registered(t)
	addr := strings.Join([]string{"192", "0", "2", "7"}, ".") + ":990"
	for _, e := range []error{
		fmt.Errorf("ftps: data connect: dial tcp %s: connect: connection refused", addr),
		fmt.Errorf("ftps: tls: %w", errors.New("read tcp 10.0.0.1:5000->"+addr+": i/o timeout")),
		errors.New("something else to " + addr),
	} {
		var logs []string
		r := newRig(t, reg, func(context.Context, string, io.Reader, int64, func(int64)) error { return e })
		r.m.cfg.Log = func(s string) { logs = append(logs, s) }
		p := prep(t, r, "print", `{"sliceId":"s_0123456789ab","plate":1,"amsMapping":[0,1]}`)
		if _, err := r.m.Commit(context.Background(), p.Token); err != nil {
			t.Fatal(err)
		}
		r.m.Wait(5 * time.Second)
		line := strings.Join(logs, "\n")
		if !strings.Contains(line, "upload failed: ") || regexp.MustCompile(`\d+\.\d+\.\d+\.\d+|:\d{2,5}`).MatchString(line) {
			t.Fatalf("log line %q", line)
		}
	}
}

func TestPrintRefusesAGenericStartGcode(t *testing.T) {
	reg, own := registered(t)
	bad := own
	bad.ID, bad.GenericStart = "s_badbadbadbad", true
	reg[bad.ID] = bad
	raw, err := os.ReadFile("../threemf/testdata/generic_start.3mf")
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "generic.3mf")
	os.WriteFile(p, raw, 0o600)
	ext, err := jobs.New(jobs.Config{DataDir: t.TempDir()}).Stage(p)
	if err != nil {
		t.Fatal(err)
	}
	reg[ext.ID] = ext
	r := newRig(t, reg, nil)
	for c, want := range map[string]string{
		`{"sliceId":"s_badbadbadbad","plate":1,"amsMapping":[0,1],"useAms":true}`:                      "start_gcode_generic",
		`{"sliceId":"s_badbadbadbad","plate":1,"amsMapping":[254],"useAms":false}`:                     "start_gcode_generic",
		`{"sliceId":"` + ext.ID + `","plate":1,"amsMapping":[0,1],"useAms":true,"allowExternal":true}`: "start_gcode_generic",
	} {
		if _, err := r.m.Prepare("print", json.RawMessage(c)); code(err) != want {
			t.Errorf("%s: want %s, got %v", c, want, err)
		}
	}
	// a staged file printed from the external spool is the user's call
	if _, err := r.m.Prepare("print", json.RawMessage(`{"sliceId":"`+ext.ID+`","plate":1,"amsMapping":[254],"useAms":false,"allowExternal":true}`)); err != nil {
		t.Errorf("external spool: %v", err)
	}
}
