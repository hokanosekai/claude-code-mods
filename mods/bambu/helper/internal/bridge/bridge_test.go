package bridge

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	pahopackets "github.com/eclipse/paho.mqtt.golang/packets"
	mqtt "github.com/mochi-mqtt/server/v2"
	"github.com/mochi-mqtt/server/v2/hooks/auth"
	"github.com/mochi-mqtt/server/v2/listeners"
	"github.com/mochi-mqtt/server/v2/packets"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

const serial = "01P00A123456"
const code = "12345678"

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

type broker struct {
	srv      *mqtt.Server
	addr     string
	mu       sync.Mutex
	requests []string
}

func startBroker(t *testing.T, ca *tlsbambu.TestCA) *broker {
	t.Helper()
	leaf, err := ca.Leaf(serial)
	if err != nil {
		t.Fatal(err)
	}
	srv := mqtt.New(&mqtt.Options{InlineClient: true})
	_ = srv.AddHook(new(auth.Hook), &auth.Options{Ledger: &auth.Ledger{Auth: auth.AuthRules{
		{Username: "bblp", Password: auth.RString(code), Allow: true},
	}}})
	port := freePort(t)
	addr := "127.0.0.1:" + strconv.Itoa(port)
	tcp := listeners.NewTCP(listeners.Config{ID: "t", Address: addr, TLSConfig: &tls.Config{Certificates: []tls.Certificate{leaf}}})
	if err := srv.AddListener(tcp); err != nil {
		t.Fatal(err)
	}
	b := &broker{srv: srv, addr: addr}
	_ = srv.Subscribe("device/"+serial+"/request", 1, func(cl *mqtt.Client, sub packets.Subscription, pk packets.Packet) {
		b.mu.Lock()
		b.requests = append(b.requests, string(pk.Payload))
		b.mu.Unlock()
		if string(pk.Payload) != "" {
			_ = srv.Publish("device/"+serial+"/report", []byte(`{"print":{"command":"push_status","gcode_state":"IDLE","nozzle_temper":25}}`), false, 0)
		}
	})
	go func() { _ = srv.Serve() }()
	t.Cleanup(func() { _ = srv.Close() })
	return b
}

func tlsCfg(t *testing.T, ca *tlsbambu.TestCA) *tls.Config {
	t.Helper()
	c, err := tlsbambu.Config(serial, ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func newCA(t *testing.T) *tlsbambu.TestCA {
	t.Helper()
	ca, err := tlsbambu.NewTestCA()
	if err != nil {
		t.Fatal(err)
	}
	return ca
}

func TestConnectsPushallAndEmitsState(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	got := make(chan state.PrinterState, 16)
	go func() {
		_ = Run(ctx, Options{
			Broker: "ssl://" + b.addr, Serial: serial, AccessCode: code, ID: "main", Model: "P1S",
			TLS:  tlsCfg(t, ca),
			Emit: func(s state.PrinterState) { got <- s },
			Log:  func(string, string) {},
		})
	}()

	for {
		select {
		case s := <-got:
			if s.Connection == "online" && s.Job.State == "IDLE" {
				if s.Serial4 != "3456" || s.Temps.Nozzle.Current == nil || *s.Temps.Nozzle.Current != 25 {
					t.Fatalf("state %+v", s)
				}
				b.mu.Lock()
				defer b.mu.Unlock()
				if len(b.requests) == 0 || !strings.Contains(b.requests[0], `"command":"pushall"`) {
					t.Fatalf("no pushall: %v", b.requests)
				}
				for _, r := range b.requests {
					if !strings.Contains(r, `"command":"pushall"`) {
						t.Fatalf("non-pushall request: %s", r)
					}
				}
				return
			}
		case <-ctx.Done():
			t.Fatal("no online IDLE state emitted")
		}
	}
}

func TestWrongAccessCodeIsAuthFailed(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var last state.PrinterState
	err := Run(ctx, Options{
		Broker: "ssl://" + b.addr, Serial: serial, AccessCode: "wrong000", ID: "main", Model: "P1S",
		TLS:  tlsCfg(t, ca),
		Emit: func(s state.PrinterState) { last = s },
		Log:  func(string, string) {},
	})
	if !errors.Is(err, ErrAuth) || last.Connection != "auth_failed" {
		t.Fatalf("err %v conn %s", err, last.Connection)
	}
}

func TestUnreachableIsReconnecting(t *testing.T) {
	ca := newCA(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	seen := map[string]bool{}
	err := Run(ctx, Options{
		Broker: "ssl://127.0.0.1:" + strconv.Itoa(freePort(t)), Serial: serial, AccessCode: code, ID: "main", Model: "P1S",
		TLS:  tlsCfg(t, ca),
		Emit: func(s state.PrinterState) { seen[s.Connection] = true },
		Log:  func(string, string) {},
	})
	if errors.Is(err, ErrAuth) {
		t.Fatal("a network failure must not be an auth failure")
	}
	if !seen["connecting"] || !seen["reconnecting"] || seen["auth_failed"] {
		t.Fatalf("seen %v", seen)
	}
}

// mochi answers a wrong access code with CONNACK return code 5 (not authorized, mapped from v5 0x86 by mochi on MQTT 3.1.1); paho
// surfaces it as ErrorRefusedNotAuthorised, which is what isAuthRefusal keys on.
func TestMochiRefusalIsReturnCode5(t *testing.T) {
	ca := newCA(t)
	b := startBroker(t, ca)
	c := paho.NewClient(paho.NewClientOptions().AddBroker("ssl://" + b.addr).SetClientID("probe").
		SetUsername("bblp").SetPassword("wrong000").SetTLSConfig(tlsCfg(t, ca)).SetAutoReconnect(false))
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
