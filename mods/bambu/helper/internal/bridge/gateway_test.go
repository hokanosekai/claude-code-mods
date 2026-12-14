package bridge

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

// between returns the text of s after the first pre up to the next quote.
func between(s, pre string) string {
	i := strings.Index(s, pre)
	if i < 0 {
		return ""
	}
	rest := s[i+len(pre):]
	return rest[:strings.Index(rest, `"`)]
}

// printerSays answers every command request with an acknowledgement carrying its sequence id.
func printerSays(result, reason string) func(string) string {
	return func(req string) string {
		seq, cmd := between(req, `"sequence_id":"`), between(req, `"command":"`)
		if seq == "" || cmd == "" || cmd == "pushall" {
			return ""
		}
		return `{"print":{"command":"` + cmd + `","sequence_id":"` + seq + `","result":"` + result + `","reason":"` + reason + `"}}`
	}
}

// online starts the bridge with the gateway and waits for the first report.
func online(t *testing.T, g *Gateway, r *rec, o Options) func() error {
	t.Helper()
	o.Gateway = g
	stop := start(o)
	waitFor(t, "online", 8*time.Second, func() bool { return r.has("online") })
	return stop
}

func TestGatewayPublishesAndReadsTheAnswer(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	b.respond = printerSays("success", "")
	r := &rec{}
	g := NewGateway()
	g.Timeout = 3 * time.Second
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()

	cmd, err := commands.Control(commands.Pause, g.NextSeq())
	if err != nil {
		t.Fatal(err)
	}
	out, err := g.Send(context.Background(), cmd)
	if err != nil || !out.Acked || !out.OK || out.FirmwareRefusal {
		t.Fatalf("%+v %v", out, err)
	}
	reqs := b.reqs()
	last := reqs[len(reqs)-1]
	if !strings.Contains(last, `"command":"pause"`) || !strings.Contains(last, `"sequence_id":"`+cmd.Seq()+`"`) {
		t.Fatalf("published %s", last)
	}
	waitFor(t, "commands ok in the state", 3*time.Second, func() bool {
		return r.any(func(s state.PrinterState) bool { return s.Commands == "ok" })
	})
}

func TestFirmwareRefusalShowsInTheState(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	b.respond = printerSays("fail", "mqtt message verify failed")
	r := &rec{}
	g := NewGateway()
	g.Timeout = 3 * time.Second
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()
	cmd, _ := commands.Control(commands.Stop, g.NextSeq())
	out, err := g.Send(context.Background(), cmd)
	if err != nil || !out.Acked || out.OK || !out.FirmwareRefusal {
		t.Fatalf("%+v %v", out, err)
	}
	waitFor(t, "refused_by_firmware", 3*time.Second, func() bool {
		return r.any(func(s state.PrinterState) bool { return s.Commands == "refused_by_firmware" })
	})
}

func TestNoAnswerIsNotAFailure(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	g := NewGateway()
	g.Timeout = 300 * time.Millisecond
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()
	cmd, _ := commands.Control(commands.Resume, g.NextSeq())
	out, err := g.Send(context.Background(), cmd)
	if err != nil || out.Acked {
		t.Fatalf("sent without confirmation: %+v %v", out, err)
	}
}

func TestSendOffline(t *testing.T) {
	g := NewGateway()
	cmd, _ := commands.Control(commands.Pause, g.NextSeq())
	if _, err := g.Send(context.Background(), cmd); !errors.Is(err, ErrOffline) {
		t.Fatalf("%v", err)
	}
	var none *Gateway
	if _, err := none.Send(context.Background(), cmd); !errors.Is(err, ErrOffline) {
		t.Fatalf("%v", err)
	}
}

// The bridge itself publishes nothing but pushall: a connected helper that never gets a confirmed action
// leaves only pushall on the request topic.
func TestBridgePublishesOnlyPushallByItself(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	o := opts(t, ca, b.addr, r)
	o.PushallAfter = 50 * time.Millisecond
	o.EmitEvery = 10 * time.Millisecond
	stop := online(t, NewGateway(), r, o)
	time.Sleep(400 * time.Millisecond) // several pushall rounds
	if err := stop(); err != nil {
		t.Fatal(err)
	}
	reqs := b.reqs()
	if len(reqs) < 2 {
		t.Fatalf("expected repeated pushall, got %v", reqs)
	}
	for _, q := range reqs {
		if !strings.Contains(q, `"command":"pushall"`) {
			t.Fatalf("the bridge published something else than pushall: %s", q)
		}
	}
}

func TestReadyToPrintFollowsTheSessionState(t *testing.T) {
	var nilG *Gateway
	if err := nilG.ReadyToPrint(); !errors.Is(err, ErrOffline) {
		t.Fatalf("nil gateway: %v", err)
	}
	if err := NewGateway().ReadyToPrint(); !errors.Is(err, ErrOffline) {
		t.Fatalf("detached gateway: %v", err)
	}
	ca := newCA(t)
	b := startBroker(t, ca, false)
	r := &rec{}
	g := NewGateway()
	g.Timeout = 3 * time.Second
	b.respond = func(req string) string {
		switch {
		case strings.Contains(req, `pushall`):
			return `{"print":{"gcode_state":"IDLE"}}`
		case strings.Contains(req, `"command":"pause"`):
			return `{"print":{"gcode_state":"RUNNING"}}`
		case strings.Contains(req, `"command":"stop"`):
			return `{"print":{"gcode_state":"IDLE","print_error":50348044}}`
		}
		return ""
	}
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()
	if err := g.ReadyToPrint(); err != nil {
		t.Fatalf("an idle online printer is ready: %v", err)
	}
	send := func(k commands.Kind) {
		cmd, _ := commands.Control(k, g.NextSeq())
		if _, err := g.Send(context.Background(), cmd); err != nil {
			t.Fatal(err)
		}
	}
	send(commands.Pause)
	waitFor(t, "busy", 3*time.Second, func() bool { return errors.Is(g.ReadyToPrint(), ErrBusy) })
	send(commands.Stop)
	waitFor(t, "error", 3*time.Second, func() bool { return errors.Is(g.ReadyToPrint(), ErrPrinterError) })
}

// With developer mode off a P1S answers with an err_code and no result: that is a refusal read at once, not a timeout.
func TestErrCodeAckIsAFirmwareRefusalNotATimeout(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	b.respond = func(req string) string {
		seq, cmd := between(req, `"sequence_id":"`), between(req, `"command":"`)
		if seq == "" || cmd == "" || cmd == "pushall" {
			return ""
		}
		return `{"print":{"command":"` + cmd + `","err_code":84033543,"param":"","sequence_id":"` + seq + `"}}`
	}
	r := &rec{}
	g := NewGateway()
	g.Timeout = 10 * time.Second
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()
	cmd, _ := commands.Control(commands.Pause, g.NextSeq())
	t0 := time.Now()
	out, err := g.Send(context.Background(), cmd)
	if err != nil || !out.Acked || out.OK || !out.FirmwareRefusal {
		t.Fatalf("%+v %v", out, err)
	}
	if time.Since(t0) > 5*time.Second {
		t.Fatal("the refusal must be read from the ack, not after the timeout")
	}
	waitFor(t, "refused_by_firmware", 3*time.Second, func() bool {
		return r.any(func(s state.PrinterState) bool { return s.Commands == "refused_by_firmware" })
	})
}

func TestSequenceIdsStartAtARandomOffsetAndNeverRepeat(t *testing.T) {
	a := NewGateway()
	x, y := a.NextSeq(), a.NextSeq()
	if x == y || x == "0" {
		t.Fatalf("%s %s", x, y)
	}
	if n, _ := strconv.Atoi(x); n <= 2000 {
		t.Fatalf("below the base: %s", x)
	}
}

// An answer with the right sequence id but another command name is not ours: the waiter keeps waiting.
func TestAckForAnotherCommandDoesNotSatisfyTheWaiter(t *testing.T) {
	g := NewGateway()
	ch := make(chan commands.Ack, 1)
	g.waiters["2001"] = waiter{ch: ch, name: "pause"}
	g.deliver(commands.Ack{Seq: "2001", Command: "stop", Result: "success"})
	select {
	case <-ch:
		t.Fatal("an answer to another command satisfied the waiter")
	default:
	}
	if _, still := g.waiters["2001"]; !still {
		t.Fatal("the waiter was dropped")
	}
	g.deliver(commands.Ack{Seq: "2001", Command: "pause", Result: "success"})
	select {
	case a := <-ch:
		if a.Command != "pause" {
			t.Fatalf("%+v", a)
		}
	default:
		t.Fatal("the matching answer was not delivered")
	}
}

// Losing the connection wakes the waiters: they stop at once with ErrUnconfirmed.
func TestDetachWakesPendingWaiters(t *testing.T) {
	g := NewGateway()
	ch := make(chan commands.Ack, 1)
	g.waiters["2001"] = waiter{ch: ch, name: "pause"}
	g.detach()
	if _, ok := <-ch; ok {
		t.Fatal("expected a closed channel")
	}
	if len(g.waiters) != 0 {
		t.Fatal("waiters not cleared")
	}
}

func TestSendRefusesAZeroCommandWithoutPublishing(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	b.respond = printerSays("success", "")
	r := &rec{}
	g := NewGateway()
	g.Timeout = 3 * time.Second
	stop := online(t, g, r, opts(t, ca, b.addr, r))
	defer stop()
	before := len(b.reqs())
	if _, err := g.Send(context.Background(), commands.Command{}); !errors.Is(err, ErrBadCommand) {
		t.Fatalf("want ErrBadCommand, got %v", err)
	}
	time.Sleep(200 * time.Millisecond)
	for _, q := range b.reqs()[before:] {
		if !strings.Contains(q, `"command":"pushall"`) {
			t.Fatalf("a zero command was published: %s", q)
		}
	}
}
