// bambu-helper: the bambu mod's child process. Reads the printer over MQTT and writes its state
// as JSON lines on stdout. Configuration comes from the environment only, never from argv.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/actions"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

var version = "dev" // set by -ldflags "-X main.version=..."

type config struct{ host, serial, code, model, id string }

// printer reports whether a printer is configured: all three of host, serial and access code.
func (c config) printer() bool { return c.host != "" && c.serial != "" && c.code != "" }

func osName() string { return runtime.GOOS }

func env() config {
	c := config{
		host:   strings.TrimSpace(os.Getenv("BAMBU_HOST")),
		serial: strings.TrimSpace(os.Getenv("BAMBU_SERIAL")),
		code:   strings.TrimSpace(os.Getenv("BAMBU_ACCESS_CODE")),
		model:  strings.TrimSpace(os.Getenv("BAMBU_MODEL")),
		id:     strings.TrimSpace(os.Getenv("BAMBU_ID")),
	}
	if c.id == "" {
		c.id = "main"
	}
	if c.model == "" {
		c.model = "P1S"
	}
	return c
}

// stderrf writes one masked line to stderr: nothing reaches stderr without going through the redactor.
func stderrf(mask func(string) string, format string, a ...any) {
	fmt.Fprintln(os.Stderr, mask(fmt.Sprintf(format, a...)))
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: bambu-helper run|capture <out.json>|version")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	c := env()
	mask := redact.New(c.serial, c.code)
	code := 0
	switch os.Args[1] {
	case "version":
		fmt.Println(version)
	case "run":
		code = run(ctx, c, mask)
	case "probe":
		code = probeMain(ctx, c, mask, os.Args[2:])
	case "capture":
		if len(os.Args) < 3 {
			fmt.Fprintln(os.Stderr, "usage: bambu-helper capture <out.json>")
			code = 2
		} else if err := capture(ctx, c, os.Args[2]); err != nil {
			stderrf(mask, "%s", err.Error())
			code = 1
		}
	default:
		fmt.Fprintln(os.Stderr, "unknown subcommand")
		code = 2
	}
	stop()
	os.Exit(code)
}

// serveStdin serves requests until r ends, then calls cancel: the helper stops with its parent, auth_failed mode included.
func serveStdin(ctx context.Context, r io.Reader, srv *rpc.Server, cancel func()) {
	defer cancel()
	_ = srv.Serve(ctx, r)
}

func run(ctx context.Context, c config, mask func(string) string) int {
	e := rpc.New(os.Stdout, mask, c.serial, c.code)
	_ = e.Hello(version)
	if f := os.Getenv("BAMBU_REPLAY_FILE"); f != "" {
		if err := replay(ctx, e, f, 2*time.Second, time.Now); err != nil {
			stderrf(mask, "%s", err.Error())
			return 1
		}
		return 0
	}
	// Requests arrive on stdin. When the parent closes it (or dies), Serve returns and the helper stops: no orphan.
	srv := rpc.NewServer(e)
	srv.Log = func(msg string) { stderrf(mask, "%s", msg) }
	ctx, cancel := context.WithCancel(ctx)
	// On the way out: end the context (a running slicer is killed with its whole group), then wait for that.
	gw := bridge.NewGateway()
	opt := optionsFromEnv(c)
	opt.gateway = gw
	opt.onPrint = func(ev actions.PrintEvent) { _ = e.Print(ev) }
	if c.printer() {
		opt.upload = ftpsUploader(c)
	}
	shutdown := registerAll(ctx, srv, opt, func(job any) { _ = e.Job(job) })
	defer func() { cancel(); shutdown() }()
	go serveStdin(ctx, os.Stdin, srv, cancel)
	if !c.printer() {
		// No printer configured: presets, 3MF inspection and slicing still work, the MQTT bridge just never starts.
		<-ctx.Done()
		return 0
	}
	pool, err := tlsbambu.BambuPool()
	if err != nil {
		stderrf(mask, "%s", err.Error())
		return 1
	}
	cfg, err := tlsbambu.Config(c.serial, pool)
	if err != nil {
		stderrf(mask, "%s", err.Error())
		return 2
	}
	err = bridge.Run(ctx, bridge.Options{
		Broker: "ssl://" + c.host + ":8883", Serial: c.serial, AccessCode: c.code, ID: c.id, Model: c.model,
		TLS:     cfg,
		Gateway: gw,
		Emit:    func(s state.PrinterState) { _ = e.State(c.id, s) },
		Log:     func(level, msg string) { _ = e.Log(level, msg) },
	})
	if errors.Is(err, bridge.ErrAuth) || errors.Is(err, bridge.ErrSerial) {
		// Stay alive and quiet: the mod shows auth_failed or bad_serial; a restart would only hammer the printer.
		<-ctx.Done()
	}
	return 0
}

// maskReport masks the secrets of a raw report like the event stream does (string values and keys,
// numbers untouched, escaped forms) and returns it pretty-printed with a trailing newline.
func maskReport(raw []byte, c config) ([]byte, error) {
	out, err := rpc.MaskJSON(raw, redact.New(c.serial, c.code), true, c.serial, c.code)
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// capture waits for one full push_status report and writes it, masked, to out (mode 0600). Run it by hand only.
func capture(ctx context.Context, c config, out string) error {
	if c.host == "" || c.serial == "" || c.code == "" {
		return errors.New("BAMBU_HOST, BAMBU_SERIAL and BAMBU_ACCESS_CODE are required")
	}
	pool, err := tlsbambu.BambuPool()
	if err != nil {
		return err
	}
	cfg, err := tlsbambu.Config(c.serial, pool)
	if err != nil {
		return err
	}
	got := make(chan []byte, 1)
	opts := paho.NewClientOptions().AddBroker("ssl://" + c.host + ":8883").SetClientID("bambu-helper-capture").
		SetUsername("bblp").SetPassword(c.code).SetTLSConfig(cfg).SetProtocolVersion(4).
		SetAutoReconnect(false).SetConnectRetry(false).SetConnectTimeout(bridge.ConnectTimeout)
	cl := paho.NewClient(opts)
	defer cl.Disconnect(250)
	if err := bridge.WaitToken(ctx, cl.Connect(), bridge.ConnectTimeout+time.Second); err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	st := cl.Subscribe("device/"+c.serial+"/report", 0, func(_ paho.Client, m paho.Message) {
		var v map[string]any
		if json.Unmarshal(m.Payload(), &v) != nil {
			return
		}
		if p, ok := v["print"].(map[string]any); ok && p["gcode_state"] != nil {
			select {
			case got <- m.Payload():
			default:
			}
		}
	})
	if err := bridge.WaitToken(ctx, st, bridge.ConnectTimeout); err != nil {
		return fmt.Errorf("subscribe: %w", err)
	}
	pub := cl.Publish("device/"+c.serial+"/request", 0, false, []byte(`{"pushing":{"sequence_id":"0","command":"pushall","version":1,"push_target":1}}`))
	if err := bridge.WaitToken(ctx, pub, bridge.ConnectTimeout); err != nil {
		return fmt.Errorf("pushall: %w", err)
	}
	t := time.NewTimer(30 * time.Second)
	defer t.Stop()
	select {
	case b := <-got:
		masked, err := maskReport(b, c)
		if err != nil {
			return err
		}
		return writePrivate(out, masked)
	case <-t.C:
		return errors.New("no full report within 30 s")
	case <-ctx.Done():
		return ctx.Err()
	}
}

// writePrivate creates or truncates path with mode 0600, tightening a pre-existing file too.
func writePrivate(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
