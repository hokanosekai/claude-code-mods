package bridge

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

// ErrOffline: there is no live MQTT session to publish on.
var ErrOffline = errors.New("no live session with the printer")

// ErrBusy: the printer is printing, paused or preparing, so a new job must not start.
var ErrBusy = errors.New("the printer is not idle")

// ErrPrinterError: the printer reports an error (HMS or print error) that blocks a new job.
var ErrPrinterError = errors.New("the printer reports an error")

// ReadyToPrint says whether a new print may start now, from the state the session holds: online, idle (IDLE, FINISH
// or FAILED) and without a reported error. It mirrors the mod's preflight for a print (spec 6).
func (g *Gateway) ReadyToPrint() error {
	if g == nil {
		return ErrOffline
	}
	g.mu.Lock()
	c, snap := g.client, g.snap
	g.mu.Unlock()
	if c == nil || snap == nil || !c.IsConnectionOpen() {
		return ErrOffline
	}
	st := snap()
	switch {
	case st.Connection != "online":
		return ErrOffline
	case st.Job.State != "IDLE" && st.Job.State != "FINISH" && st.Job.State != "FAILED":
		return ErrBusy
	case len(st.Errors) > 0:
		return ErrPrinterError
	}
	return nil
}

// AckTimeout is how long Send waits for the printer's answer to a command.
const AckTimeout = 5 * time.Second

// Outcome is what the printer said about a command.
type Outcome struct {
	Acked           bool   // an answer with our sequence id came back
	OK              bool   // and it said success
	FirmwareRefusal bool   // and it reads as a refusal for lack of developer mode
	Reason          string // the printer's reason, untrusted: the caller cleans it
}

// Gateway is the only path for commands inside internal/. It takes a commands.Command, which only the builders of
// package commands can make, and it is only ever called by the confirmed action path (package actions). The bridge
// itself never calls Send: its one publish of its own is pushall. Outside internal/ the binary has two more
// publishers: the pushall of `capture` (main.go) and the hand-run `probe` tool (probe.go: pushall, and `probe send`
// behind a typed SEND on the controlling terminal). Neither is reachable from the mod.
type Gateway struct {
	// Timeout is the wait for an answer; zero means AckTimeout.
	Timeout time.Duration

	mu      sync.Mutex
	client  paho.Client
	topic   string
	snap    func() state.PrinterState // the live session's state, nil when detached
	seq     int
	waiters map[string]chan commands.Ack
}

func NewGateway() *Gateway { return &Gateway{seq: 2000, waiters: map[string]chan commands.Ack{}} }

// NextSeq hands out sequence ids: never "0", which is pushall's.
func (g *Gateway) NextSeq() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.seq++
	return strconv.Itoa(g.seq)
}

func (g *Gateway) attach(c paho.Client, topic string, snap func() state.PrinterState) {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.client, g.topic, g.snap = c, topic, snap
	g.mu.Unlock()
}

func (g *Gateway) detach() {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.client, g.topic, g.snap = nil, "", nil
	g.mu.Unlock()
}

// deliver hands an acknowledgement read from a report to the Send waiting for it.
func (g *Gateway) deliver(a commands.Ack) {
	if g == nil {
		return
	}
	g.mu.Lock()
	ch, ok := g.waiters[a.Seq]
	if ok {
		delete(g.waiters, a.Seq)
	}
	g.mu.Unlock()
	if ok {
		ch <- a // buffered: never blocks
	}
}

// Send publishes cmd and waits for its answer. Without an answer in time the outcome is Acked=false and the error
// is nil: the command went out, the printer did not confirm.
func (g *Gateway) Send(ctx context.Context, cmd commands.Command) (Outcome, error) {
	if g == nil {
		return Outcome{}, ErrOffline
	}
	ch := make(chan commands.Ack, 1)
	g.mu.Lock()
	c, topic := g.client, g.topic
	if c == nil || !c.IsConnectionOpen() {
		g.mu.Unlock()
		return Outcome{}, ErrOffline
	}
	g.waiters[cmd.Seq()] = ch
	g.mu.Unlock()
	drop := func() {
		g.mu.Lock()
		delete(g.waiters, cmd.Seq())
		g.mu.Unlock()
	}
	wait := g.Timeout
	if wait == 0 {
		wait = AckTimeout
	}
	if err := WaitToken(ctx, c.Publish(topic, 0, false, cmd.Payload()), wait); err != nil {
		drop()
		return Outcome{}, err
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case a := <-ch:
		return Outcome{Acked: true, OK: a.OK(), FirmwareRefusal: a.FirmwareRefusal(), Reason: a.Reason}, nil
	case <-t.C:
		drop()
		return Outcome{}, nil
	case <-ctx.Done():
		drop()
		return Outcome{}, ctx.Err()
	}
}
