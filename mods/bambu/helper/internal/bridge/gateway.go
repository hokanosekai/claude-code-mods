package bridge

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

// ErrOffline: there is no live MQTT session to publish on.
var ErrOffline = errors.New("no live session with the printer")

// ErrBadCommand: the command is a zero value (no sequence id or no payload): nothing is published.
var ErrBadCommand = errors.New("empty command")

// ErrUnconfirmed: the command was published but the wait for its answer ended without one (the caller gave up, or
// the connection dropped). The printer may or may not have acted on it. A command that was never published is
// another error.
var ErrUnconfirmed = errors.New("command published, no answer from the printer")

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

// AMS lists the AMS units of the live session; ok is false when there is none.
func (g *Gateway) AMS() ([]state.AMS, bool) {
	if g == nil {
		return nil, false
	}
	g.mu.Lock()
	c, snap := g.client, g.snap
	g.mu.Unlock()
	if c == nil || snap == nil || !c.IsConnectionOpen() {
		return nil, false
	}
	return snap().AMS, true
}

// AckTimeout is how long Send waits for the printer's answer to a command.
const AckTimeout = 5 * time.Second

// Outcome is what the printer said about a command.
type Outcome struct {
	Acked           bool // an answer with our sequence id and command name came back
	OK              bool // and it said success
	FirmwareRefusal bool // and it reads as a refusal for lack of developer mode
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
	waiters map[string]waiter
}

// waiter is a Send waiting for an answer: the answer must carry both the sequence id and the command name sent.
type waiter struct {
	ch   chan commands.Ack // closed without a value when the connection is lost
	name string
}

// NewGateway starts the sequence ids at a random offset, so a late answer from a previous run of the helper does
// not collide with a command of this one.
func NewGateway() *Gateway {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return &Gateway{seq: 2000 + int(binary.BigEndian.Uint32(b[:])%1_000_000), waiters: map[string]waiter{}}
}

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
	for seq, w := range g.waiters { // wake every Send: the answer can no longer come
		delete(g.waiters, seq)
		close(w.ch)
	}
	g.mu.Unlock()
}

// deliver hands an acknowledgement read from a report to the Send waiting for it.
func (g *Gateway) deliver(a commands.Ack) {
	if g == nil {
		return
	}
	g.mu.Lock()
	w, ok := g.waiters[a.Seq]
	if ok && w.name == a.Command {
		delete(g.waiters, a.Seq)
	} else {
		ok = false // an answer to another command under the same sequence id is not ours
	}
	g.mu.Unlock()
	if ok {
		w.ch <- a // buffered: never blocks
	}
}

// Send publishes cmd and waits for its answer. Without an answer in time the outcome is Acked=false and the error
// is nil: the command went out, the printer did not confirm. When the wait ends otherwise after the publish (ctx
// cancelled, connection lost) the error is ErrUnconfirmed (or ErrOffline when the session was gone at the start).
func (g *Gateway) Send(ctx context.Context, cmd commands.Command) (Outcome, error) {
	if g == nil {
		return Outcome{}, ErrOffline
	}
	if cmd.Seq() == "" || len(cmd.Payload()) == 0 {
		return Outcome{}, ErrBadCommand
	}
	ch := make(chan commands.Ack, 1)
	g.mu.Lock()
	c, topic := g.client, g.topic
	if c == nil || !c.IsConnectionOpen() {
		g.mu.Unlock()
		return Outcome{}, ErrOffline
	}
	g.waiters[cmd.Seq()] = waiter{ch: ch, name: cmd.Name()}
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
		if ctx.Err() != nil || errors.Is(err, errTimeout) { // the write may have gone out
			return Outcome{}, fmt.Errorf("%w: %v", ErrUnconfirmed, err)
		}
		return Outcome{}, err
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case a, ok := <-ch:
		if !ok {
			return Outcome{}, ErrUnconfirmed
		}
		return Outcome{Acked: true, OK: a.OK(), FirmwareRefusal: a.FirmwareRefusal()}, nil
	case <-t.C:
		drop()
		return Outcome{}, nil
	case <-ctx.Done():
		drop()
		return Outcome{}, fmt.Errorf("%w: %v", ErrUnconfirmed, ctx.Err())
	}
}
