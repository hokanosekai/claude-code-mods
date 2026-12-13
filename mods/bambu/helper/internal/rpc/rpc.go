// Package rpc writes the helper's events to stdout as JSON lines (protocol 1).
package rpc

import (
	"bytes"
	"encoding/json"
	"io"
	"sync"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
)

const Protocol = 1

type Emitter struct {
	mu      sync.Mutex
	w       io.Writer
	redact  func(string) string
	escaped func(string) string
}

// New builds an emitter. redact masks string values before marshaling, so numbers and the
// JSON structure are never touched; nil means identity. secrets feed a last pass on the
// marshaled text for their JSON-escaped form (defense in depth).
func New(w io.Writer, redactFn func(string) string, secrets ...string) *Emitter {
	if redactFn == nil {
		redactFn = func(s string) string { return s }
	}
	return &Emitter{w: w, redact: redactFn, escaped: redact.Escaped(secrets...)}
}

// scrub masks every string value and key of a decoded JSON value.
func (e *Emitter) scrub(v any) any {
	switch x := v.(type) {
	case string:
		return e.redact(x)
	case []any:
		for i := range x {
			x[i] = e.scrub(x[i])
		}
		return x
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[e.redact(k)] = e.scrub(val)
		}
		return out
	default:
		return v
	}
}

func (e *Emitter) Emit(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber() // numbers stay byte for byte
	var tree any
	if err := dec.Decode(&tree); err != nil {
		return err
	}
	b, err := json.Marshal(e.scrub(tree))
	if err != nil {
		return err
	}
	line := e.escaped(string(b)) + "\n"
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
