package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/bridge"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/commands"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/rpc"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

// probe is the hand-run tool for the capture session on a real printer (Task C7). It is not part of what the mod
// runs. `listen` only reads. `send` publishes one command built by the same builders the helper uses, and only after
// the person typed SEND on the controlling terminal (/dev/tty). `put` asks the same way. Both write masked JSON lines to a file of mode 0600.

const (
	probeMaxBytes = 20 << 20
	probeMaxPut   = 200 << 20 // the same limit as a staged 3MF
)

// ttyPath is the controlling terminal. A variable only so a test can point it elsewhere.
var ttyPath = "/dev/tty"

// askOnTTY shows what is about to happen on the controlling terminal and returns true only when the person types
// SEND there. It reads /dev/tty, never stdin: a pipe, a redirect or a script cannot answer for the person. When the
// terminal cannot be opened (no controlling terminal) or is not a character device, it refuses without asking.
func askOnTTY(what string) (bool, error) {
	tty, err := os.OpenFile(ttyPath, os.O_RDWR, 0)
	if err != nil {
		return false, errors.New("probe needs a terminal: it asks you to type SEND on /dev/tty")
	}
	defer tty.Close()
	fi, err := tty.Stat()
	if err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		return false, errors.New("probe needs a terminal: it asks you to type SEND on /dev/tty")
	}
	fmt.Fprintf(tty, "%s\nType SEND to go on, anything else to stop: ", what)
	line, _ := bufio.NewReader(tty).ReadString('\n')
	return strings.TrimSpace(line) == "SEND", nil
}

// needTTY checks, before any connection, that a terminal is there to ask on.
func needTTY() error {
	tty, err := os.OpenFile(ttyPath, os.O_RDWR, 0)
	if err != nil {
		return errors.New("probe needs a terminal: it asks you to type SEND on /dev/tty")
	}
	defer tty.Close()
	if fi, err := tty.Stat(); err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		return errors.New("probe needs a terminal: it asks you to type SEND on /dev/tty")
	}
	return nil
}

type probeConn struct {
	cl   paho.Client
	c    config
	mask func(string) string
	out  *bufio.Writer
	f    *os.File
	size int
}

func probeOpen(ctx context.Context, c config, outPath string) (*probeConn, error) {
	if c.host == "" || c.serial == "" || c.code == "" {
		return nil, errors.New("BAMBU_HOST, BAMBU_SERIAL and BAMBU_ACCESS_CODE are required")
	}
	pool, err := tlsbambu.BambuPool()
	if err != nil {
		return nil, err
	}
	cfg, err := tlsbambu.Config(c.serial, pool)
	if err != nil {
		return nil, err
	}
	f, err := os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	_ = f.Chmod(0o600)
	opts := paho.NewClientOptions().AddBroker("ssl://" + c.host + ":8883").SetClientID("bambu-helper-probe").
		SetUsername("bblp").SetPassword(c.code).SetTLSConfig(cfg).SetProtocolVersion(4).
		SetAutoReconnect(false).SetConnectRetry(false).SetConnectTimeout(bridge.ConnectTimeout)
	cl := paho.NewClient(opts)
	if err := bridge.WaitToken(ctx, cl.Connect(), bridge.ConnectTimeout+time.Second); err != nil {
		f.Close()
		return nil, fmt.Errorf("connect: %w", err)
	}
	return &probeConn{cl: cl, c: c, mask: redact.New(c.serial, c.code), out: bufio.NewWriter(f), f: f}, nil
}

func (p *probeConn) close() { p.cl.Disconnect(250); _ = p.out.Flush(); _ = p.f.Close() }

// dropKey removes every member named key, at any depth, from a JSON document. Anything that is not JSON comes back
// unchanged (it is masked as a string by the caller).
func dropKey(raw []byte, key string) []byte {
	var v any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil || dec.More() {
		return raw
	}
	var strip func(any)
	strip = func(n any) {
		switch x := n.(type) {
		case map[string]any:
			delete(x, key)
			for _, c := range x {
				strip(c)
			}
		case []any:
			for _, c := range x {
				strip(c)
			}
		}
	}
	strip(v)
	out, err := json.Marshal(v)
	if err != nil {
		return raw
	}
	return out
}

// record writes one masked line: {"at":ms,"topic":"report"|"sent" (request lines never appear: the printer refuses that subscription),"msg":...}.
func (p *probeConn) record(topic string, raw []byte) {
	if p.size > probeMaxBytes {
		return
	}
	raw = dropKey(raw, "user_id") // an account id: never in a capture
	masked, err := rpc.MaskJSON(raw, p.mask, false, p.c.serial, p.c.code)
	if err != nil {
		masked, _ = json.Marshal(p.mask(string(raw))) // not JSON: keep it as a masked string
	}
	line, _ := json.Marshal(map[string]any{"at": time.Now().UnixMilli(), "topic": topic, "msg": json.RawMessage(masked)})
	p.size += len(line) + 1
	_, _ = p.out.Write(append(line, '\n'))
}

// subscribe listens on the report topic only: the printer drops a client that subscribes to the request topic. The
// answer to a command (print.command, result, sequence_id) comes back on report.
func (p *probeConn) subscribe(ctx context.Context) error {
	tok := p.cl.Subscribe("device/"+p.c.serial+"/report", 0, func(_ paho.Client, m paho.Message) { p.record("report", m.Payload()) })
	if err := bridge.WaitToken(ctx, tok, bridge.ConnectTimeout); err != nil {
		return fmt.Errorf("subscribe report: %w", err)
	}
	return nil
}

// probeListen records both topics for secs seconds (or until interrupted). It publishes pushall once, nothing else.
func probeListen(ctx context.Context, c config, out string, secs int) error {
	p, err := probeOpen(ctx, c, out)
	if err != nil {
		return err
	}
	defer p.close()
	if err := p.subscribe(ctx); err != nil {
		return err
	}
	_ = bridge.WaitToken(ctx, p.cl.Publish("device/"+c.serial+"/request", 0, false, []byte(`{"pushing":{"sequence_id":"0","command":"pushall","version":1,"push_target":1}}`)), bridge.ConnectTimeout)
	select {
	case <-time.After(time.Duration(secs) * time.Second):
	case <-ctx.Done():
	}
	return nil
}

// probeBuild turns the words after `send` into a command built by package commands.
func probeBuild(args []string) (commands.Command, error) {
	if len(args) == 0 {
		return commands.Command{}, errors.New("kinds: pause, resume, stop, temp, slot, print")
	}
	const seq = "9001"
	need := func(n int) error {
		if len(args) < n {
			return errors.New("not enough arguments")
		}
		return nil
	}
	var perr error
	atoi := func(s string) int {
		n, err := strconv.Atoi(s)
		if err != nil && perr == nil {
			perr = fmt.Errorf("%q is not a number", s)
		}
		return n
	}
	cmd, err := probeKind(args, seq, need, atoi)
	if perr != nil { // a word that is not a number: nothing is built
		return commands.Command{}, perr
	}
	return cmd, err
}

func probeKind(args []string, seq string, need func(int) error, atoi func(string) int) (commands.Command, error) {
	switch args[0] {
	case "pause", "resume", "stop":
		return commands.Control(commands.Kind(args[0]), seq)
	case "temp": // temp nozzle|bed <celsius>
		if err := need(3); err != nil {
			return commands.Command{}, err
		}
		return commands.SetTemp(seq, args[1], atoi(args[2]), nil)
	case "slot": // slot <global> <tray_info_idx> <type> <color> <min> <max>
		if err := need(7); err != nil {
			return commands.Command{}, err
		}
		return commands.SetSlot(seq, commands.SlotParams{Global: atoi(args[1]), TrayInfoIdx: args[2], TrayType: args[3], Color: args[4], TempMin: atoi(args[5]), TempMax: atoi(args[6])})
	case "print": // print <file already on the printer> <plate> <ams slot or -1>
		if err := need(4); err != nil {
			return commands.Command{}, err
		}
		slot := atoi(args[3])
		return commands.StartPrint(seq, commands.PrintParams{Plate: atoi(args[2]), FileName: args[1], SubtaskName: "probe", UseAMS: slot >= 0, AMSMapping: []int{slot}})
	}
	return commands.Command{}, errors.New("kinds: pause, resume, stop, temp, slot, print")
}

// probeSend publishes one command after a typed confirmation, then records the printer's answers for 15 s.
func probeSend(ctx context.Context, c config, out string, args []string) error {
	if err := needTTY(); err != nil {
		return err
	}
	cmd, err := probeBuild(args)
	if err != nil {
		return err
	}
	p, err := probeOpen(ctx, c, out)
	if err != nil {
		return err
	}
	defer p.close()
	if err := p.subscribe(ctx); err != nil {
		return err
	}
	yes, err := askOnTTY("About to publish on the printer:\n" + p.mask(string(cmd.Payload())))
	if err != nil {
		return err
	}
	if !yes {
		return errors.New("not sent")
	}
	p.record("sent", cmd.Payload())
	if err := bridge.WaitToken(ctx, p.cl.Publish("device/"+c.serial+"/request", 0, false, cmd.Payload()), bridge.ConnectTimeout); err != nil {
		return fmt.Errorf("publish: %w", err)
	}
	select {
	case <-time.After(15 * time.Second):
	case <-ctx.Done():
	}
	return nil
}

// probePut stores a local file on the printer through the helper's own FTPS client and reports what it did, after
// a typed SEND on the terminal. The file must be a regular file (no link, no device), at most probeMaxPut bytes.
func probePut(ctx context.Context, c config, local, name string) error {
	if c.host == "" || c.serial == "" || c.code == "" {
		return errors.New("BAMBU_HOST, BAMBU_SERIAL and BAMBU_ACCESS_CODE are required")
	}
	if err := needTTY(); err != nil {
		return err
	}
	f, size, err := safefile.OpenRegular(local, probeMaxPut)
	if err != nil {
		return errors.New(safefile.Reason(err, local))
	}
	defer f.Close()
	yes, err := askOnTTY(fmt.Sprintf("About to upload %d bytes to the printer's storage as %s", size, name))
	if err != nil {
		return err
	}
	if !yes {
		return errors.New("not sent")
	}
	err = ftpsUploader(c)(ctx, name, f, size, func(n int64) { fmt.Fprintf(os.Stderr, "\r%d / %d bytes", n, size) })
	fmt.Fprintln(os.Stderr)
	return err
}

func probeMain(ctx context.Context, c config, mask func(string) string, args []string) int {
	usage := func() int {
		fmt.Fprintln(os.Stderr, "usage: bambu-helper probe listen <out.jsonl> [seconds] | send <out.jsonl> <kind> [args] | put <file.3mf> <name.3mf>")
		return 2
	}
	if len(args) < 2 {
		return usage()
	}
	var err error
	switch args[0] {
	case "listen":
		secs := 120
		if len(args) > 2 {
			secs, _ = strconv.Atoi(args[2])
		}
		err = probeListen(ctx, c, args[1], secs)
	case "send":
		if len(args) < 3 {
			return usage()
		}
		err = probeSend(ctx, c, args[1], args[2:])
	case "put":
		if len(args) < 3 {
			return usage()
		}
		err = probePut(ctx, c, args[1], args[2])
	default:
		return usage()
	}
	if err != nil {
		stderrf(mask, "%s", err.Error())
		return 1
	}
	return 0
}
