package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	mqtt "github.com/mochi-mqtt/server/v2"
	"github.com/mochi-mqtt/server/v2/listeners"
	"github.com/mochi-mqtt/server/v2/packets"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

const e2eSerial = "01P00A123456"
const e2eCode = "12345678"

type e2eAuth struct{ mqtt.HookBase }

func (e2eAuth) ID() string { return "e2e-auth" }
func (e2eAuth) Provides(b byte) bool {
	return b == mqtt.OnConnectAuthenticate || b == mqtt.OnACLCheck
}
func (e2eAuth) OnConnectAuthenticate(_ *mqtt.Client, pk packets.Packet) bool {
	return string(pk.Connect.Username) == "bblp" && string(pk.Connect.Password) == e2eCode
}
func (e2eAuth) OnACLCheck(*mqtt.Client, string, bool) bool { return true }

// printer is a TLS MQTT broker that records every request and answers each command with a success.
type printer struct {
	addr string
	mu   sync.Mutex
	reqs []string
}

func (p *printer) requests() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.reqs...)
}

func startPrinter(t *testing.T, ca *tlsbambu.TestCA) *printer {
	t.Helper()
	leaf, err := ca.Leaf(e2eSerial)
	if err != nil {
		t.Fatal(err)
	}
	srv := mqtt.New(&mqtt.Options{InlineClient: true})
	if err := srv.AddHook(&e2eAuth{}, nil); err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := "127.0.0.1:" + strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
	l.Close()
	if err := srv.AddListener(listeners.NewTCP(listeners.Config{ID: "t", Address: addr, TLSConfig: &tls.Config{Certificates: []tls.Certificate{leaf}}})); err != nil {
		t.Fatal(err)
	}
	p := &printer{addr: addr}
	report := "device/" + e2eSerial + "/report"
	_ = srv.Subscribe("device/"+e2eSerial+"/request", 1, func(_ *mqtt.Client, _ packets.Subscription, pk packets.Packet) {
		body := string(pk.Payload)
		p.mu.Lock()
		p.reqs = append(p.reqs, body)
		p.mu.Unlock()
		out := `{"print":{"command":"push_status","gcode_state":"IDLE"}}`
		if i := strings.Index(body, `"sequence_id":"`); i >= 0 && !strings.Contains(body, "pushall") {
			rest := body[i+len(`"sequence_id":"`):]
			seq := rest[:strings.Index(rest, `"`)]
			j := strings.Index(body, `"command":"`)
			rest = body[j+len(`"command":"`):]
			out = `{"print":{"command":"` + rest[:strings.Index(rest, `"`)] + `","sequence_id":"` + seq + `","result":"success","reason":""}}`
		}
		_ = srv.Publish(report, []byte(out), false, 0)
	})
	go func() { _ = srv.Serve() }()
	t.Cleanup(func() { _ = srv.Close() })
	return p
}

// rpcClient talks to a registerAll server over a pipe, as the mod talks to the helper.
type rpcClient struct {
	t   *testing.T
	in  io.Writer
	out *lockedBuf
	n   int
}

func (c *rpcClient) ask(method, params string) map[string]any {
	c.t.Helper()
	c.n++
	id := "r" + strconv.Itoa(c.n)
	if _, err := io.WriteString(c.in, `{"id":"`+id+`","method":"`+method+`","params":`+params+"}\n"); err != nil {
		c.t.Fatal(err)
	}
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		c.out.mu.Lock()
		for _, l := range bytes.Split(c.out.b.Bytes(), []byte("\n")) {
			var m map[string]any
			if json.Unmarshal(l, &m) == nil && m["id"] == id {
				c.out.mu.Unlock()
				return m
			}
		}
		c.out.mu.Unlock()
	}
	c.t.Fatalf("no answer to %s", method)
	return nil
}

func TestActionsReachTheBrokerOnlyWhenConfirmed(t *testing.T) {
	ca, err := tlsbambu.NewTestCA()
	if err != nil {
		t.Fatal(err)
	}
	pr := startPrinter(t, ca)
	cfg, err := tlsbambu.Config(e2eSerial, ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	gw := bridge.NewGateway()
	var online sync.WaitGroup
	online.Add(1)
	var once sync.Once
	go func() {
		_ = bridge.Run(ctx, bridge.Options{
			Broker: "ssl://" + pr.addr, Serial: e2eSerial, AccessCode: e2eCode, ID: "main", Model: "P1S", TLS: cfg, Gateway: gw,
			Emit: func(s state.PrinterState) {
				if s.Connection == "online" {
					once.Do(online.Done)
				}
			},
			Log: func(string, string) {},
		})
	}()
	online.Wait()

	var out lockedBuf
	srv := rpc.NewServer(rpc.New(&out, redact.New(e2eSerial, e2eCode)))
	o := opts()
	o.gateway = gw
	defer registerAll(ctx, srv, o, func(any) {})()
	pipeR, pipeW := io.Pipe()
	go func() { _ = srv.Serve(ctx, pipeR) }()
	defer pipeW.Close()
	c := &rpcClient{t: t, in: pipeW, out: &out}

	onlyPushall := func() {
		t.Helper()
		for _, q := range pr.requests() {
			if !strings.Contains(q, `"command":"pushall"`) {
				t.Fatalf("something other than pushall reached the printer: %s", q)
			}
		}
	}

	// Prepare then cancel: the printer hears nothing.
	p := c.ask("action.prepare", `{"kind":"stop","params":{}}`)
	token := p["result"].(map[string]any)["token"].(string)
	c.ask("action.cancel", `{"token":"`+token+`"}`)
	if m := c.ask("action.commit", `{"token":"`+token+`"}`); m["error"].(map[string]any)["code"] != "no_pending" {
		t.Fatalf("%v", m)
	}
	// A temperature outside the bounds never gets as far as a token.
	if m := c.ask("action.prepare", `{"kind":"temp","params":{"target":"nozzle","celsius":350}}`); m["error"].(map[string]any)["code"] != "out_of_bounds" {
		t.Fatalf("%v", m)
	}
	// A forged token sends nothing.
	c.ask("action.commit", `{"token":"deadbeefdeadbeef"}`)
	onlyPushall()

	// Prepare then commit: exactly the prepared command, once.
	p = c.ask("action.prepare", `{"kind":"pause","params":{}}`)
	token = p["result"].(map[string]any)["token"].(string)
	m := c.ask("action.commit", `{"token":"`+token+`"}`)
	res := m["result"].(map[string]any)
	if res["sent"] != true || res["acked"] != true {
		t.Fatalf("%v", m)
	}
	var pauses int
	for _, q := range pr.requests() {
		if strings.Contains(q, `"command":"pause"`) {
			pauses++
		}
	}
	if pauses != 1 {
		t.Fatalf("pause published %d times: %v", pauses, pr.requests())
	}
	// Neither the serial nor the access code appears in anything the helper wrote.
	if s := out.b.String(); strings.Contains(s, e2eCode) || strings.Contains(s, e2eSerial) {
		t.Fatalf("a secret reached the output: %s", s)
	}
}
