// Package rpc writes the helper's events to stdout as JSON lines (protocol 1).
package rpc

import (
	"encoding/json"
	"io"
	"sync"
)

const Protocol = 1

type Emitter struct {
	mu     sync.Mutex
	w      io.Writer
	redact func(string) string
}

func New(w io.Writer, redact func(string) string) *Emitter {
	return &Emitter{w: w, redact: redact}
}

func (e *Emitter) Emit(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	line := e.redact(string(b)) + "\n"
	e.mu.Lock()
	defer e.mu.Unlock()
	_, err = io.WriteString(e.w, line)
	return err
}

func (e *Emitter) Hello(version string) error {
	return e.Emit(map[string]any{"t": "hello", "version": version, "protocol": Protocol})
}

func (e *Emitter) State(id string, state any) error {
	return e.Emit(map[string]any{"t": "state", "id": id, "state": state})
}

func (e *Emitter) Log(level, msg string) error {
	return e.Emit(map[string]any{"t": "log", "level": level, "msg": msg})
}
