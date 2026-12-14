package bridge

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	pahopackets "github.com/eclipse/paho.mqtt.golang/packets"
	mqtt "github.com/mochi-mqtt/server/v2"
	"github.com/mochi-mqtt/server/v2/listeners"
	"github.com/mochi-mqtt/server/v2/packets"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

const serial = "01P00A123456"
const code = "12345678"
const reportTopic = "device/" + serial + "/report"

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

// hook is the broker's auth: it counts CONNECT attempts and can refuse credentials or the
// subscription to the report topic on demand.
type hook struct {
	mqtt.HookBase
	denyAuth atomic.Bool
	denySub  atomic.Bool
	auths    atomic.Int32
}

func (h *hook) ID() string { return "test-hook" }
func (h *hook) Provides(b byte) bool {
	return b == mqtt.OnConnectAuthenticate || b == mqtt.OnACLCheck
}
func (h *hook) OnConnectAuthenticate(cl *mqtt.Client, pk packets.Packet) bool {
	h.auths.Add(1)
	return !h.denyAuth.Load() && string(pk.Connect.Username) == "bblp" && string(pk.Connect.Password) == code
}
func (h *hook) OnACLCheck(cl *mqtt.Client, topic string, write bool) bool {
	return write || topic != reportTopic || !h.denySub.Load()
}

type broker struct {
	srv      *mqtt.Server
	hook     *hook
	addr     string
	mu       sync.Mutex
	requests []string
	respond  func(request string) string // when set: a report to publish in answer to a request
}

func (b *broker) reqs() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]string(nil), b.requests...)
}

// startBroker starts a TLS MQTT broker; with reply it answers every request with a push_status report.
func startBroker(t *testing.T, ca *tlsbambu.TestCA, reply bool) *broker {
	t.Helper()
	leaf, err := ca.Leaf(serial)
	if err != nil {
		t.Fatal(err)
	}
	srv := mqtt.New(&mqtt.Options{InlineClient: true})
	h := &hook{}
	if err := srv.AddHook(h, nil); err != nil {
		t.Fatal(err)
	}
	addr := "127.0.0.1:" + strconv.Itoa(freePort(t))
	tcp := listeners.NewTCP(listeners.Config{ID: "t", Address: addr, TLSConfig: &tls.Config{Certificates: []tls.Certificate{leaf}}})
	if err := srv.AddListener(tcp); err != nil {
		t.Fatal(err)
	}
	b := &broker{srv: srv, hook: h, addr: addr}
	_ = srv.Subscribe("device/"+serial+"/request", 1, func(cl *mqtt.Client, sub packets.Subscription, pk packets.Packet) {
		b.mu.Lock()
		b.requests = append(b.requests, string(pk.Payload))
		b.mu.Unlock()
		if b.respond != nil {
			if out := b.respond(string(pk.Payload)); out != "" {
				_ = srv.Publish(reportTopic, []byte(out), false, 0)
			}
		}
		if reply {
			_ = srv.Publish(reportTopic, []byte(`{"print":{"command":"push_status","gcode_state":"IDLE","nozzle_temper":25}}`), false, 0)
		}
	})
	go func() { _ = srv.Serve() }()
	t.Cleanup(func() { _ = srv.Close() })
	return b
}

func newCA(t *testing.T) *tlsbambu.TestCA {
	t.Helper()
	ca, err := tlsbambu.NewTestCA()
	if err != nil {
		t.Fatal(err)
	}
	return ca
}

func tlsCfg(t *testing.T, ca *tlsbambu.TestCA) *tls.Config {
	t.Helper()
	c, err := tlsbambu.Config(serial, ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// rec collects emitted states without ever blocking the bridge.
type rec struct {
	mu     sync.Mutex
	states []state.PrinterState
}

func (r *rec) emit(s state.PrinterState) {
	r.mu.Lock()
	r.states = append(r.states, s)
	r.mu.Unlock()
}

func (r *rec) any(f func(state.PrinterState) bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, s := range r.states {
		if f(s) {
			return true
		}
	}
	return false
}

func (r *rec) has(conn string) bool {
	return r.any(func(s state.PrinterState) bool { return s.Connection == conn })
}

func (r *rec) last() state.PrinterState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.states[len(r.states)-1]
}

func waitFor(t *testing.T, what string, d time.Duration, cond func() bool) {
	t.Helper()
	end := time.Now().Add(d)
	for !cond() {
		if time.Now().After(end) {
			t.Fatalf("timeout waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func opts(t *testing.T, ca *tlsbambu.TestCA, addr string, r *rec) Options {
	return Options{
		Broker: "ssl://" + addr, Serial: serial, AccessCode: code, ID: "main", Model: "P1S",
		TLS: tlsCfg(t, ca), Emit: r.emit, Log: func(string, string) {},
	}
}

// start runs the bridge in the background; stop cancels it and returns its result.
func start(o Options) (stop func() error) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Run(ctx, o) }()
	return func() error { cancel(); return <-done }
}

func TestConnectsPushallAndEmitsState(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	stop := start(opts(t, ca, b.addr, r))
	defer stop()

	waitFor(t, "online IDLE state", 8*time.Second, func() bool {
		return r.any(func(s state.PrinterState) bool { return s.Connection == "online" && s.Job.State == "IDLE" })
	})
	r.mu.Lock()
	snapshot := append([]state.PrinterState(nil), r.states...)
	r.mu.Unlock()
	for _, s := range snapshot {
		if s.Connection == "online" {
			if s.Serial4 != "3456" || s.Temps.Nozzle.Current == nil || *s.Temps.Nozzle.Current != 25 {
				t.Fatalf("state %+v", s)
			}
			break
		}
	}
	reqs := b.reqs()
	if len(reqs) == 0 {
		t.Fatal("no request")
	}
	for _, q := range reqs {
		if !strings.Contains(q, `"command":"pushall"`) {
			t.Fatalf("non-pushall request: %s", q)
		}
	}
}

func TestWrongAccessCodeIsAuthFailedAndTriedOnce(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	o := opts(t, ca, b.addr, r)
	o.AccessCode = "wrong000"
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := Run(ctx, o)
	if !errors.Is(err, ErrAuth) || r.last().Connection != "auth_failed" {
		t.Fatalf("err %v conn %s", err, r.last().Connection)
	}
	if n := b.hook.auths.Load(); n != 1 {
		t.Fatalf("a refused CONNECT must cost one attempt, broker saw %d", n)
	}
}

// mochi answers a wrong access code with CONNACK return code 5 (not authorized, mapped from v5
// 0x86 by mochi on MQTT 3.1.1); paho surfaces it as ErrorRefusedNotAuthorised, which is what
// isAuthRefusal keys on.
func TestMochiRefusalIsReturnCode5(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	c := paho.NewClient(paho.NewClientOptions().AddBroker("ssl://" + b.addr).SetClientID("probe").
		SetUsername("bblp").SetPassword("wrong000").SetTLSConfig(tlsCfg(t, ca)).SetAutoReconnect(false).SetProtocolVersion(4))
	tok := c.Connect()
	if !tok.WaitTimeout(5 * time.Second) {
		t.Fatal("connect timed out")
	}
	if !errors.Is(tok.Error(), pahopackets.ErrorRefusedNotAuthorised) {
		t.Fatalf("got %v", tok.Error())
	}
	if rc := tok.(*paho.ConnectToken).ReturnCode(); rc != 5 {
		t.Fatalf("return code %d", rc)
	}
	if isAuthRefusal(errors.New("network Error")) || isAuthRefusal(context.DeadlineExceeded) || isAuthRefusal(nil) {
		t.Fatal("non-auth errors must not count as auth refusal")
	}
}

func TestUnreachableIsReconnecting(t *testing.T) {
	ca := newCA(t)
	r := &rec{}
	stop := start(opts(t, ca, "127.0.0.1:"+strconv.Itoa(freePort(t)), r))
	waitFor(t, "reconnecting", 5*time.Second, func() bool { return r.has("reconnecting") })
	if err := stop(); errors.Is(err, ErrAuth) {
		t.Fatal("a network failure must not be an auth failure")
	}
	if !r.has("connecting") || r.has("auth_failed") {
		t.Fatal("unexpected states")
	}
}

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}
func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// A session that connects but never delivers a report (here: the subscription is refused) is a
// failed attempt: the counters are not reset on CONNACK, so the retries reach offline.
func TestConnectThenDropReachesOffline(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	b.hook.denySub.Store(true)
	r := &rec{}
	clk := &fakeClock{t: time.Unix(1_000_000_000, 0)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	o := opts(t, ca, b.addr, r)
	o.Now = clk.now
	o.Wait = func(ctx context.Context, d time.Duration) bool {
		clk.add(d)
		if r.has("offline") {
			cancel()
		}
		return ctx.Err() == nil
	}
	if err := Run(ctx, o); err != nil {
		t.Fatal(err)
	}
	if !r.has("reconnecting") || !r.has("offline") {
		t.Fatal("expected reconnecting then offline")
	}
	if r.has("online") {
		t.Fatal("never online without a report")
	}
	if b.hook.auths.Load() < 5 {
		t.Fatalf("expected several connect attempts, got %d", b.hook.auths.Load())
	}
}

// A printer that never answers pushall is never shown online, and the session is dropped as a failed attempt.
func TestMutePrinterIsNeverOnline(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, false)
	r := &rec{}
	o := opts(t, ca, b.addr, r)
	o.PushallAfter, o.StaleAfter, o.EmitEvery = 100*time.Millisecond, 150*time.Millisecond, 20*time.Millisecond
	stop := start(o)
	waitFor(t, "reconnecting after the mute timeout", 5*time.Second, func() bool { return r.has("reconnecting") })
	_ = stop()
	if r.has("online") {
		t.Fatal("a mute printer must not be shown online")
	}
	if len(b.reqs()) == 0 {
		t.Fatal("pushall was never sent")
	}
}

func TestCancelDuringConnectReturnsFast(t *testing.T) {
	ca := newCA(t)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() { // accepts and never speaks TLS
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			defer c.Close()
		}
	}()
	r := &rec{}
	stop := start(opts(t, ca, l.Addr().String(), r))
	time.Sleep(300 * time.Millisecond)
	done := make(chan struct{})
	go func() { _ = stop(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Run did not return within 1 s of the cancel")
	}
}

// After a session that worked, a refused code shows auth_failed but keeps retrying slowly.
func TestAuthRefusedAfterSuccessKeepsRetrying(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var waits []time.Duration
	var wmu sync.Mutex
	o := opts(t, ca, b.addr, r)
	o.Wait = func(ctx context.Context, d time.Duration) bool {
		wmu.Lock()
		waits = append(waits, d)
		wmu.Unlock()
		if d == OfflineRetry {
			cancel()
		}
		return ctx.Err() == nil
	}
	done := make(chan error, 1)
	go func() { done <- Run(ctx, o) }()
	waitFor(t, "online", 8*time.Second, func() bool { return r.has("online") })
	b.hook.denyAuth.Store(true)
	cl, ok := b.srv.Clients.Get("bambu-helper-main")
	if !ok {
		t.Fatal("client not found")
	}
	_ = b.srv.DisconnectClient(cl, packets.CodeDisconnect)
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run returned %v, want nil (retry, not terminal)", err)
		}
	case <-time.After(8 * time.Second):
		t.Fatal("Run did not reach the slow retry")
	}
	if !r.has("auth_failed") {
		t.Fatal("auth_failed not shown")
	}
	wmu.Lock()
	got := append([]time.Duration(nil), waits...)
	wmu.Unlock()
	if len(got) == 0 || got[len(got)-1] != OfflineRetry {
		t.Fatalf("waits %v", got)
	}
	if l := r.last(); l.Retry == nil || l.Retry.Attempt < 1 {
		t.Fatalf("auth retry must show attempt >= 1, got %+v", l.Retry)
	}
}

// paho 1.5.2 reads ConnectTimeout 0 as "no timeout": a hung broker would then block a connect forever.
// The bridge must never hand it a zero.
func TestConnectTimeoutDefaultIsNeverZero(t *testing.T) {
	o := Options{}
	o.defaults()
	if o.ConnectTimeout <= 0 || o.ConnectTimeout != ConnectTimeout {
		t.Fatalf("ConnectTimeout %v", o.ConnectTimeout)
	}
}

// A certificate whose CN is not the configured serial must come out of paho and crypto/tls as an
// error errors.Is can match, and the bridge must show it as bad_serial, not as a network error.
func TestSerialMismatchSurvivesPahoWrapping(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	cfg, err := tlsbambu.Config("00M00A00000000", ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	c := paho.NewClient(paho.NewClientOptions().AddBroker("ssl://" + b.addr).SetClientID("probe").
		SetUsername("bblp").SetPassword(code).SetTLSConfig(cfg).SetAutoReconnect(false).SetProtocolVersion(4))
	tok := c.Connect()
	if !tok.WaitTimeout(5 * time.Second) {
		t.Fatal("connect timed out")
	}
	if !errors.Is(tok.Error(), tlsbambu.ErrSerialMismatch) || !isSerialMismatch(tok.Error()) {
		t.Fatalf("errors.Is lost the sentinel: %v", tok.Error())
	}
	if isSerialMismatch(errors.New("network Error")) || isSerialMismatch(nil) {
		t.Fatal("non-mismatch errors matched")
	}
}

func TestWrongSerialIsBadSerialAndStops(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca, true)
	r := &rec{}
	o := opts(t, ca, b.addr, r)
	cfg, err := tlsbambu.Config("00M00A00000000", ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	o.TLS = cfg
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err = Run(ctx, o)
	if !errors.Is(err, ErrSerial) || r.last().Connection != "bad_serial" {
		t.Fatalf("err %v conn %s", err, r.last().Connection)
	}
	if r.has("reconnecting") {
		t.Fatal("a serial mismatch must not look like a network error")
	}
}
