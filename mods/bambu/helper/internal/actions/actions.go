// Package actions is the only road from a request to the printer. A write is two calls: Prepare validates it,
// builds the command and returns a summary plus a single-use token; Commit, called only after the user said yes,
// sends exactly what was prepared. Nothing is published between the two, and nothing at all when the user does not
// confirm (Cancel, an expired token, or no Commit). One action waits at a time.
package actions

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/jobs"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/presets"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

// Sender is what the actions need of the MQTT gateway.
type Sender interface {
	NextSeq() string
	Send(ctx context.Context, c commands.Command) (bridge.Outcome, error)
	// ReadyToPrint is nil when the printer is online, idle and reports no error: the state a print may start from.
	// Otherwise bridge.ErrOffline, ErrBusy or ErrPrinterError.
	ReadyToPrint() error
}

// Slices is the registry of what may be printed.
type Slices interface {
	Slice(id string) (jobs.Slice, bool)
}

// Uploader stores a file on the printer under name and reports the bytes sent so far.
type Uploader func(ctx context.Context, name string, r io.Reader, size int64, progress func(sent int64)) error

// PrintEvent is the progress of one print job, sent to the mod as {"t":"print","print":{...}}.
type PrintEvent struct {
	PrintID string `json:"printId"`
	Phase   string `json:"phase"` // uploading, sending, sent, failed
	Percent int    `json:"percent"`
	Acked   bool   `json:"acked"` // sent: the printer confirmed project_file
	Error   *Err   `json:"error"`
}

type Err struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type Config struct {
	Ctx     context.Context // the helper's: ends an upload in progress
	Sender  Sender
	Slices  Slices
	Library func() (*presets.Library, error)
	Upload  Uploader
	Emit    func(PrintEvent)
	Now     func() time.Time
	Log     func(string)
	// AMS lists the AMS units of the live session; ok is false without one. Nil skips the check of a slot against
	// the live units (tests).
	AMS func() (units []state.AMS, ok bool)
	TTL time.Duration // how long a prepared action waits for its Commit; default 10 min
}

type pending struct {
	token    string
	kind     commands.Kind
	deadline time.Time
	build    func(seq string) (commands.Command, error) // every kind but print
	print    *printJob
}

type Manager struct {
	cfg Config
	mu  sync.Mutex
	cur *pending
	// idx caches the filament index of the library it was built from. idxMu guards it and is held while it is built,
	// so the index is never built under mu (which every take, Cancel and Prepare needs).
	idxMu  sync.Mutex
	idxLib *presets.Library
	idx    map[string]*presets.Flat
	// printing is set while a print job (upload then project_file) runs: one at a time.
	printing bool
	wg       sync.WaitGroup
}

func New(cfg Config) *Manager {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.TTL == 0 {
		cfg.TTL = 10 * time.Minute
	}
	if cfg.Ctx == nil {
		cfg.Ctx = context.Background()
	}
	if cfg.Emit == nil {
		cfg.Emit = func(PrintEvent) {}
	}
	if cfg.Log == nil {
		cfg.Log = func(string) {}
	}
	return &Manager{cfg: cfg}
}

// Wait returns when a running print job is over (the helper's context ended it), or after d.
func (m *Manager) Wait(d time.Duration) {
	done := make(chan struct{})
	go func() { m.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(d):
	}
}

// Prepared is the answer to Prepare: the summary is what the user is asked to confirm, built by the helper from
// the values it will send.
type Prepared struct {
	Token   string         `json:"token"`
	Kind    string         `json:"kind"`
	Summary map[string]any `json:"summary"`
	TTLSec  int            `json:"ttlSec"`
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func bad(format string, a ...any) *rpc.Error { return rpc.Errf("bad_params", format, a...) }

// Prepare validates a write and parks it. It publishes nothing.
func (m *Manager) Prepare(kind string, params json.RawMessage) (Prepared, error) {
	m.mu.Lock()
	if m.cur != nil && m.cfg.Now().Before(m.cur.deadline) {
		m.mu.Unlock()
		return Prepared{}, rpc.Errf("action_busy", "another action is waiting for its confirmation")
	}
	m.cur = nil
	busy := m.printing
	m.mu.Unlock()
	if busy && commands.Kind(kind) == commands.Print {
		return Prepared{}, rpc.Errf("print_busy", "a print is already being sent")
	}

	var p *pending
	var summary map[string]any
	var err error
	switch commands.Kind(kind) {
	case commands.Pause, commands.Resume, commands.Stop:
		p, summary = control(commands.Kind(kind))
	case commands.Temp:
		p, summary, err = m.prepareTemp(params)
	case commands.AMSSlot:
		p, summary, err = m.prepareSlot(params)
	case commands.Print:
		p, summary, err = m.preparePrint(params)
	default:
		err = bad("unknown action")
	}
	if err != nil {
		return Prepared{}, err
	}
	p.token = randHex(8)
	p.deadline = m.cfg.Now().Add(m.cfg.TTL)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cur != nil && m.cfg.Now().Before(m.cur.deadline) { // lost a race with another Prepare
		return Prepared{}, rpc.Errf("action_busy", "another action is waiting for its confirmation")
	}
	m.cur = p
	return Prepared{Token: p.token, Kind: kind, Summary: summary, TTLSec: int(m.cfg.TTL.Seconds())}, nil
}

// take removes and returns the pending action when the token is its own and it has not expired.
func (m *Manager) take(token string) (*pending, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.cur
	if p == nil || token == "" || subtle.ConstantTimeCompare([]byte(p.token), []byte(token)) != 1 {
		return nil, rpc.Errf("no_pending", "no such action is waiting for confirmation")
	}
	m.cur = nil // single use, even when what follows fails
	if !m.cfg.Now().Before(p.deadline) {
		return nil, rpc.Errf("expired", "the confirmation took too long: ask again")
	}
	return p, nil
}

// Cancel drops the pending action. It never fails: cancelling nothing is fine.
func (m *Manager) Cancel(token string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cur != nil && token != "" && subtle.ConstantTimeCompare([]byte(m.cur.token), []byte(token)) == 1 {
		m.cur = nil
	}
}

// Result is what a confirmed non-print action did.
type Result struct {
	Sent    bool   `json:"sent"`
	Acked   bool   `json:"acked"`
	PrintID string `json:"printId,omitempty"`
}

// Commit runs a prepared action the user confirmed.
func (m *Manager) Commit(ctx context.Context, token string) (Result, error) {
	p, err := m.take(token)
	if err != nil {
		return Result{}, err
	}
	if p.print != nil {
		id, err := m.startPrint(p.print)
		if err != nil {
			return Result{}, err
		}
		return Result{Sent: false, PrintID: id}, nil
	}
	cmd, err := p.build(m.cfg.Sender.NextSeq())
	if err != nil {
		return Result{}, bad("%v", err)
	}
	out, err := m.cfg.Sender.Send(ctx, cmd)
	switch {
	case errors.Is(err, bridge.ErrOffline):
		return Result{}, rpc.Errf("offline", "the printer is not connected")
	case errors.Is(err, bridge.ErrUnconfirmed):
		m.cfg.Log("send unconfirmed: " + err.Error())
		return Result{}, rpc.Errf("send_unknown", "the command may have been sent: no answer came, check the printer")
	case err != nil:
		m.cfg.Log("send failed: " + err.Error())
		return Result{}, rpc.Errf("send_failed", "the command could not be sent")
	case out.Acked && !out.OK && out.FirmwareRefusal:
		return Result{}, rpc.Errf("refused_by_firmware", "the firmware refused the command: developer mode (LAN-only commands) is probably off on the printer")
	case out.Acked && !out.OK:
		return Result{}, rpc.Errf("printer_refused", "the printer refused the command")
	}
	return Result{Sent: true, Acked: out.Acked}, nil
}

func control(k commands.Kind) (*pending, map[string]any) {
	return &pending{kind: k, build: func(seq string) (commands.Command, error) { return commands.Control(k, seq) }}, map[string]any{"action": string(k)}
}
