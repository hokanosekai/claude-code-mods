// Package rpc writes the helper's events to stdout as JSON lines (protocol 2).
package rpc

import (
	"bytes"
	"encoding/json"
	"io"
	"sync"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
)

const Protocol = 2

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
func scrub(v any, redactFn func(string) string) any {
	switch x := v.(type) {
	case string:
		return redactFn(x)
	case []any:
		for i := range x {
			x[i] = scrub(x[i], redactFn)
		}
		return x
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[redactFn(k)] = scrub(val, redactFn)
		}
		return out
	default:
		return v
	}
}

// maskJSON decodes raw (numbers kept byte for byte), masks string values and keys, re-marshals
// (keys sorted, optionally indented), then masks the escaped form of the secrets on the text.
func maskJSON(raw []byte, redactFn, escaped func(string) string, indent bool) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var tree any
	if err := dec.Decode(&tree); err != nil {
		return nil, err
	}
	tree = scrub(tree, redactFn)
	var b []byte
	var err error
	if indent {
		b, err = json.MarshalIndent(tree, "", "  ")
	} else {
		b, err = json.Marshal(tree)
	}
	if err != nil {
		return nil, err
	}
	return []byte(escaped(string(b))), nil
}

// MaskJSON masks the secrets in a JSON document the way Emit does: string values and keys go
// through redactFn (nil means identity), numbers are never touched, and the JSON-escaped form of
// each secret is masked on the marshaled text. Used for files written outside the event stream.
func MaskJSON(raw []byte, redactFn func(string) string, indent bool, secrets ...string) ([]byte, error) {
	if redactFn == nil {
		redactFn = func(s string) string { return s }
	}
	return maskJSON(raw, redactFn, redact.Escaped(secrets...), indent)
}

// MaxReply is the largest reply line the helper sends: the mod drops lines over 1 MiB.
const MaxReply = 900 << 10

func (e *Emitter) encode(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	b, err := maskJSON(raw, e.redact, e.escaped, false)
	if err != nil {
		return "", err
	}
	return string(b) + "\n", nil
}

func (e *Emitter) Emit(v any) error {
	line, err := e.encode(v)
	if err != nil {
		return err
	}
	return e.write(line)
}

func (e *Emitter) write(line string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	_, err := io.WriteString(e.w, line)
	return err
}

func (e *Emitter) Hello(version string) error {
	return e.Emit(map[string]any{"t": "hello", "version": version, "protocol": Protocol})
}

func (e *Emitter) State(id string, state any) error {
	return e.Emit(map[string]any{"t": "state", "id": id, "state": state})
}

// Print sends the progress of a print job (upload, then project_file).
func (e *Emitter) Print(ev any) error { return e.Emit(map[string]any{"t": "print", "print": ev}) }

func (e *Emitter) Log(level, msg string) error {
	return e.Emit(map[string]any{"t": "log", "level": level, "msg": msg})
}
