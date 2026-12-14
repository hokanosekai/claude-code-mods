package main

import (
	"bufio"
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
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

// probe is the hand-run tool for the capture session on a real printer (Task C7). It is not part of what the mod
// runs. `listen` only reads. `send` publishes one command built by the same builders the helper uses, and only after
// the person typed SEND on a real terminal. Both write masked JSON lines to a file of mode 0600.

const probeMaxBytes = 20 << 20

func isTerminal(f *os.File) bool {
	fi, err := f.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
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

// record writes one masked line: {"at":ms,"topic":"report"|"request"|"sent","msg":...}.
func (p *probeConn) record(topic string, raw []byte) {
	if p.size > probeMaxBytes {
		return
	}
	masked, err := rpc.MaskJSON(raw, p.mask, false, p.c.serial, p.c.code)
	if err != nil {
		masked, _ = json.Marshal(p.mask(string(raw))) // not JSON: keep it as a masked string
	}
	line, _ := json.Marshal(map[string]any{"at": time.Now().UnixMilli(), "topic": topic, "msg": json.RawMessage(masked)})
	p.size += len(line) + 1
	_, _ = p.out.Write(append(line, '\n'))
}

func (p *probeConn) subscribe(ctx context.Context) error {
	for _, t := range []string{"report", "request"} {
		topic := t
		tok := p.cl.Subscribe("device/"+p.c.serial+"/"+topic, 0, func(_ paho.Client, m paho.Message) { p.record(topic, m.Payload()) })
		if err := bridge.WaitToken(ctx, tok, bridge.ConnectTimeout); err != nil {
			return fmt.Errorf("subscribe %s: %w", topic, err)
		}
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
	atoi := func(s string) int { n, _ := strconv.Atoi(s); return n }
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
	if !isTerminal(os.Stdin) || !isTerminal(os.Stderr) {
		return errors.New("probe send needs a terminal: it asks you to type SEND")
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
	fmt.Fprintf(os.Stderr, "About to publish on the printer:\n%s\nType SEND to publish, anything else to stop: ", p.mask(string(cmd.Payload())))
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	if strings.TrimSpace(line) != "SEND" {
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

// probePut stores a local file on the printer through the helper's own FTPS client and reports what it did.
func probePut(ctx context.Context, c config, local, name string) error {
	if c.host == "" || c.serial == "" || c.code == "" {
		return errors.New("BAMBU_HOST, BAMBU_SERIAL and BAMBU_ACCESS_CODE are required")
	}
	f, err := os.Open(local)
	if err != nil {
		return err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	err = ftpsUploader(c)(ctx, name, f, fi.Size(), func(n int64) { fmt.Fprintf(os.Stderr, "\r%d / %d bytes", n, fi.Size()) })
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
