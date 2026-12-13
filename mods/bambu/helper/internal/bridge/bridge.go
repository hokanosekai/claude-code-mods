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

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
)

var ErrAuth = errors.New("access code refused by the printer")

type Options struct {
	Broker     string // ssl://host:8883
	Serial     string
	AccessCode string
	ID         string
	Model      string
	TLS        *tls.Config
	Emit       func(state.PrinterState)
	Log        func(level, msg string)
}

type session struct {
	o        Options
	mu       sync.Mutex
	raw      map[string]any
	last     *time.Time
	conn     string
	retry    *state.Retry
	dirty    bool
	lastPush time.Time
}

func (s *session) snapshot() state.PrinterState {
	return state.Normalize(s.raw, state.Meta{
		ID: s.o.ID, Serial: s.o.Serial, Model: s.o.Model, Connection: s.conn, Retry: s.retry, LastMessage: s.last,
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

// Run blocks until ctx ends (nil) or the printer refuses the access code (ErrAuth).
func Run(ctx context.Context, o Options) error {
	s := &session{o: o, raw: map[string]any{}, conn: "connecting"}
	s.setConn("connecting", nil)
	report := "device/" + o.Serial + "/report"
	request := "device/" + o.Serial + "/request"

	var firstFailure time.Time
	attempt := 0
	for {
		if ctx.Err() != nil {
			return nil
		}
		lost := make(chan struct{}, 1)
		opts := paho.NewClientOptions().
			AddBroker(o.Broker).
			SetClientID("bambu-helper-" + o.ID).
			SetUsername("bblp").
			SetPassword(o.AccessCode).
			SetTLSConfig(o.TLS).
			SetAutoReconnect(false).
			SetConnectRetry(false).
			SetConnectTimeout(ConnectTimeout).
			SetKeepAlive(30 * time.Second).
			SetConnectionLostHandler(func(paho.Client, error) {
				select {
				case lost <- struct{}{}:
				default:
				}
			})
		c := paho.NewClient(opts)
		tok := c.Connect()
		ok := tok.WaitTimeout(ConnectTimeout + time.Second)
		err := tok.Error()
		if ok && err == nil {
			attempt, firstFailure = 0, time.Time{}
			s.serve(ctx, c, report, request, lost)
			c.Disconnect(250)
			if ctx.Err() != nil {
				return nil
			}
		} else if isAuthRefusal(err) {
			s.setConn("auth_failed", nil)
			return ErrAuth
		} else if err != nil {
			o.Log("warn", "connection failed: "+err.Error())
		}

		attempt++
		if firstFailure.IsZero() {
			firstFailure = time.Now()
		}
		phase, wait := RetryPhase(firstFailure, time.Now(), attempt)
		s.setConn(phase, &state.Retry{Attempt: attempt, NextRetryAt: time.Now().Add(wait).UnixMilli()})
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}

// serve runs while the connection holds: subscribe, pushall, merge reports, emit, keep the printer
// talking. It returns when the context ends, the connection is lost or the subscription fails.
func (s *session) serve(ctx context.Context, c paho.Client, report, request string, lost <-chan struct{}) {
	msgs := make(chan []byte, 64)
	sub := c.Subscribe(report, 0, func(_ paho.Client, m paho.Message) {
		select {
		case msgs <- m.Payload():
		default: // drop under pressure: the next full report catches up
		}
	})
	if !sub.WaitTimeout(ConnectTimeout) || sub.Error() != nil {
		return // treated as a lost connection by the caller
	}
	s.setConn("online", nil)
	c.Publish(request, 0, false, pushall())
	s.mu.Lock()
	s.lastPush = time.Now()
	s.mu.Unlock()

	tick := time.NewTicker(EmitEvery)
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
			now := time.Now()
			s.mu.Lock()
			state.Merge(s.raw, p)
			s.last = &now
			s.conn = "online"
			s.retry = nil
			s.dirty = true
			s.mu.Unlock()
		case now := <-tick.C:
			s.mu.Lock()
			silent := s.last == nil || now.Sub(*s.last) >= PushallAfter
			if silent && now.Sub(s.lastPush) >= PushallAfter {
				s.lastPush = now
				s.mu.Unlock()
				c.Publish(request, 0, false, pushall())
				s.mu.Lock()
			}
			if s.last != nil && now.Sub(*s.last) >= StaleAfter && s.conn == "online" {
				s.conn = "stale"
				s.dirty = true
			}
			if s.dirty {
				snap := s.snapshot()
				s.dirty = false
				s.mu.Unlock()
				s.o.Emit(snap)
				continue
			}
			s.mu.Unlock()
		}
	}
}
