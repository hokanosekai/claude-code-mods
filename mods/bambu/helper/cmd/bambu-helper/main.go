// bambu-helper: the bambu mod's child process. Reads the printer over MQTT and writes its state
// as JSON lines on stdout. Configuration comes from the environment only, never from argv.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/state"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

var version = "dev" // set by -ldflags "-X main.version=..."

type config struct{ host, serial, code, model, id string }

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
	case "capture":
		if len(os.Args) < 3 {
			fmt.Fprintln(os.Stderr, "usage: bambu-helper capture <out.json>")
			code = 2
		} else if err := capture(ctx, c, mask, os.Args[2]); err != nil {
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
	if c.host == "" || c.serial == "" || c.code == "" {
		stderrf(mask, "BAMBU_HOST, BAMBU_SERIAL and BAMBU_ACCESS_CODE are required")
		return 2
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
		TLS:  cfg,
		Emit: func(s state.PrinterState) { _ = e.State(c.id, s) },
		Log:  func(level, msg string) { _ = e.Log(level, msg) },
	})
	if errors.Is(err, bridge.ErrAuth) {
		// Stay alive and quiet: the mod shows auth_failed; a restart would only hammer the printer.
		<-ctx.Done()
	}
	return 0
}

// capture waits for one full push_status report and writes it, masked, to out (mode 0600). Run it by hand only.
func capture(ctx context.Context, c config, mask func(string) string, out string) error {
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
		SetUsername("bblp").SetPassword(c.code).SetTLSConfig(cfg).SetAutoReconnect(false)
	cl := paho.NewClient(opts)
	if t := cl.Connect(); !t.WaitTimeout(15*time.Second) || t.Error() != nil {
		return fmt.Errorf("connect: %v", t.Error())
	}
	defer cl.Disconnect(250)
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
	if !st.WaitTimeout(10*time.Second) || st.Error() != nil {
		return fmt.Errorf("subscribe: %v", st.Error())
	}
	cl.Publish("device/"+c.serial+"/request", 0, false, []byte(`{"pushing":{"sequence_id":"0","command":"pushall","version":1,"push_target":1}}`))
	select {
	case b := <-got:
		var pretty map[string]any
		if err := json.Unmarshal(b, &pretty); err != nil {
			return err
		}
		ind, err := json.MarshalIndent(pretty, "", "  ")
		if err != nil {
			return err
		}
		return writePrivate(out, []byte(mask(string(ind))+"\n"))
	case <-time.After(30 * time.Second):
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
