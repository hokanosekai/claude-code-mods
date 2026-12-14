// Package bridge keeps one MQTT connection to the printer: connect, subscribe, pushall, merge every
// report, normalize, emit at most every 500 ms, and reconnect with backoff. It never sends a command
// other than pushall.
package bridge

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	"github.com/eclipse/paho.mqtt.golang/packets"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

var ErrAuth = errors.New("access code refused by the printer")

// ErrSerial: the printer certificate CN is not the configured serial, before any session ever worked.
var ErrSerial = errors.New("printer certificate does not match the configured serial")

var errTimeout = errors.New("timed out")

type Options struct {
	Broker     string // ssl://host:8883
	Serial     string
	AccessCode string
	ID         string
	Model      string
	TLS        *tls.Config
	Emit       func(state.PrinterState)
	Log        func(level, msg string)
	// Gateway, when set, publishes the confirmed commands on this session and reads their answers. Nil: pushall only.
	Gateway *Gateway

	// Test seams. Zero values mean the real clock, a real cancelable timer and the package defaults.
	Now            func() time.Time
	Wait           func(ctx context.Context, d time.Duration) bool // false when ctx ended
	PushallAfter   time.Duration
	StaleAfter     time.Duration
	EmitEvery      time.Duration
	ConnectTimeout time.Duration
}

func (o *Options) defaults() {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Wait == nil {
		o.Wait = realWait
	}
	if o.PushallAfter == 0 {
		o.PushallAfter = PushallAfter
	}
	if o.StaleAfter == 0 {
		o.StaleAfter = StaleAfter
	}
	if o.EmitEvery == 0 {
		o.EmitEvery = EmitEvery
	}
	if o.ConnectTimeout == 0 {
		o.ConnectTimeout = ConnectTimeout
	}
}

func realWait(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// WaitToken waits for a paho token without ignoring ctx or the clock: it returns the token's
// error, ctx's error or a timeout error, whichever comes first.
func WaitToken(ctx context.Context, tok paho.Token, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-tok.Done():
		return tok.Error()
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return errTimeout
	}
}

type session struct {
	o        Options
	mu       sync.Mutex
	raw      map[string]any
	last     *time.Time
	conn     string
	retry    *state.Retry
	dirty    bool
	commands string // unknown, ok, refused_by_firmware: what the last command answer said
	lastPush time.Time

	// Owned by the Run goroutine (serve runs on it too).
	attempt      int
	firstFailure time.Time
	everReported bool // a report has been merged in this process: the credentials are known good
}

func (s *session) snapshot() state.PrinterState {
	return state.Normalize(s.raw, state.Meta{
		ID: s.o.ID, Serial: s.o.Serial, Model: s.o.Model, Connection: s.conn, Retry: s.retry, LastMessage: s.last, Commands: s.commands,
	})
}

func (s *session) setConn(c string, r *state.Retry) {
	s.mu.Lock()
	s.conn, s.retry = c, r
	snap := s.snapshot()
	s.dirty = false
	s.mu.Unlock()
	s.o.Emit(snap)
}

func pushall() []byte {
	return []byte(`{"pushing":{"sequence_id":"0","command":"pushall","version":1,"push_target":1}}`)
}

// isAuthRefusal is true only for a CONNACK refusal about credentials. A timeout, a TLS failure or a
// network error is never an auth failure.
func isAuthRefusal(err error) bool {
	return errors.Is(err, packets.ErrorRefusedBadUsernameOrPassword) || errors.Is(err, packets.ErrorRefusedNotAuthorised)
}

// isSerialMismatch is true when the connect error carries the tlsbambu sentinel.
func isSerialMismatch(err error) bool { return errors.Is(err, tlsbambu.ErrSerialMismatch) }

// Run blocks until ctx ends (nil) or the printer refuses the access code before any session ever
// worked (ErrAuth). After a past success a refusal shows auth_failed and is retried every minute.
func Run(ctx context.Context, o Options) error {
	o.defaults()
	s := &session{o: o, raw: map[string]any{}, conn: "connecting"}
	s.setConn("connecting", nil)
	report := "device/" + o.Serial + "/report"
	request := "device/" + o.Serial + "/request"

	for {
		if ctx.Err() != nil {
			return nil
		}
		lost := make(chan struct{}, 1)
		copts := paho.NewClientOptions().
			AddBroker(o.Broker).
			SetClientID("bambu-helper-" + o.ID).
			SetUsername("bblp").
			SetPassword(o.AccessCode).
			SetTLSConfig(o.TLS).
			SetProtocolVersion(4). // MQTT 3.1.1 only: no 3.1 fallback, so a refused CONNECT costs one attempt
			SetAutoReconnect(false).
			SetConnectRetry(false).
			SetConnectTimeout(o.ConnectTimeout).
			SetKeepAlive(30 * time.Second).
			SetConnectionLostHandler(func(paho.Client, error) {
				select {
				case lost <- struct{}{}:
				default:
				}
			})
		c := paho.NewClient(copts)
		err := WaitToken(ctx, c.Connect(), o.ConnectTimeout+time.Second)
		switch {
		case err == nil:
			s.serve(ctx, c, report, request, lost)
			c.Disconnect(250)
			if ctx.Err() != nil {
				return nil
			}
		case ctx.Err() != nil:
			c.Disconnect(0)
			return nil
		case isSerialMismatch(err):
			c.Disconnect(0)
			if !s.everReported {
				s.setConn("bad_serial", nil)
				return ErrSerial
			}
			s.setConn("bad_serial", &state.Retry{Attempt: s.attempt, NextRetryAt: o.Now().Add(OfflineRetry).UnixMilli()})
			if !o.Wait(ctx, OfflineRetry) {
				return nil
			}
			continue
		case isAuthRefusal(err):
			c.Disconnect(0)
			if !s.everReported {
				s.setConn("auth_failed", nil)
				return ErrAuth
			}
			s.setConn("auth_failed", &state.Retry{Attempt: s.attempt, NextRetryAt: o.Now().Add(OfflineRetry).UnixMilli()})
			if !o.Wait(ctx, OfflineRetry) {
				return nil
			}
			continue
		default:
			// Timeout or network error: close the client so a connect that completes late
			// can never become a ghost session.
			c.Disconnect(0)
			o.Log("warn", "connection failed: "+err.Error())
		}

		s.attempt++
		if s.firstFailure.IsZero() {
			s.firstFailure = o.Now()
		}
		phase, wait := RetryPhase(s.firstFailure, o.Now(), s.attempt)
		s.setConn(phase, &state.Retry{Attempt: s.attempt, NextRetryAt: o.Now().Add(wait).UnixMilli()})
		if !o.Wait(ctx, wait) {
			return nil
		}
	}
}

func (s *session) pushall(ctx context.Context, c paho.Client, request string) {
	if err := WaitToken(ctx, c.Publish(request, 0, false, pushall()), s.o.ConnectTimeout); err != nil && ctx.Err() == nil {
		s.o.Log("warn", "pushall publish failed: "+err.Error())
	}
}

// serve runs while the connection holds: subscribe, pushall, merge reports, emit, keep the printer
// talking. It returns when the context ends, the connection is lost, the subscription fails or the
// printer stays mute for twice the pushall delay. The state only turns online on the first report
// of this session, and the backoff counters only reset then.
func (s *session) serve(ctx context.Context, c paho.Client, report, request string, lost <-chan struct{}) {
	msgs := make(chan []byte, 64)
	sub := c.Subscribe(report, 0, func(_ paho.Client, m paho.Message) {
		select {
		case msgs <- m.Payload():
		default: // drop under pressure: the next full report catches up
		}
	})
	if err := WaitToken(ctx, sub, s.o.ConnectTimeout); err != nil {
		if ctx.Err() == nil {
			s.o.Log("warn", "subscribe failed: "+err.Error())
		}
		return
	}
	if st, ok := sub.(*paho.SubscribeToken); ok && st.Result()[report] > 2 { // 0x80: refused by the broker
		s.o.Log("warn", "subscription to the report topic refused")
		return
	}
	s.o.Gateway.attach(c, request, func() state.PrinterState {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.snapshot()
	})
	defer s.o.Gateway.detach()
	connectedAt := s.o.Now()
	s.mu.Lock()
	conn, retry := s.conn, s.retry
	if s.last == nil {
		conn, retry = "connecting", nil
	} else if connectedAt.Sub(*s.last) >= s.o.StaleAfter {
		conn, retry = "stale", nil
	}
	s.lastPush = connectedAt
	s.mu.Unlock()
	s.setConn(conn, retry)
	s.pushall(ctx, c, request)

	reported := false
	tick := time.NewTicker(s.o.EmitEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-lost:
			return
		case b := <-msgs:
			var m map[string]any
			if json.Unmarshal(b, &m) != nil {
				continue
			}
			p, ok := m["print"].(map[string]any)
			if !ok {
				continue
			}
			now := s.o.Now()
			if !reported {
				reported, s.everReported = true, true
				s.attempt, s.firstFailure = 0, time.Time{}
			}
			ack, isAck := commands.ParseAck(p)
			if isAck {
				s.o.Gateway.deliver(ack)
			}
			s.mu.Lock()
			state.Merge(s.raw, p)
			if isAck {
				s.noteAck(ack)
			}
			s.last = &now
			s.conn = "online"
			s.retry = nil
			s.dirty = true
			s.mu.Unlock()
		case <-tick.C:
			now := s.o.Now()
			if !reported && now.Sub(connectedAt) >= 2*s.o.PushallAfter {
				s.o.Log("warn", "no report from the printer, dropping the session")
				return
			}
			s.mu.Lock()
			ref := connectedAt
			if reported && s.last != nil {
				ref = *s.last
			}
			needPush := now.Sub(ref) >= s.o.PushallAfter && now.Sub(s.lastPush) >= s.o.PushallAfter
			if needPush {
				s.lastPush = now
			}
			if reported && s.last != nil && now.Sub(*s.last) >= s.o.StaleAfter && s.conn == "online" {
				s.conn = "stale"
				s.dirty = true
			}
			emit := s.dirty
			var snap state.PrinterState
			if emit {
				snap = s.snapshot()
				s.dirty = false
			}
			s.mu.Unlock()
			if needPush {
				s.pushall(ctx, c, request)
			}
			if emit {
				s.o.Emit(snap)
			}
		}
	}
}

// noteAck records what a command answer says about the firmware: a refusal for lack of developer mode shows in the
// state. The caller holds s.mu.
func (s *session) noteAck(a commands.Ack) {
	switch {
	case a.OK():
		s.commands = "ok"
	case a.FirmwareRefusal():
		s.commands = "refused_by_firmware"
	}
}
