package rpc

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sync"
	"unicode"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

// Error is what a handler returns for a refusal the caller can act on. Any other error reads as "internal".
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func Errf(code, format string, a ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// Decode reads the params of a request into v. An absent object reads as {}; anything unreadable is bad_params.
func Decode(p json.RawMessage, v any) error {
	if len(p) == 0 {
		p = json.RawMessage("{}")
	}
	if err := json.Unmarshal(p, v); err != nil {
		return Errf("bad_params", "parameters are not valid for this method")
	}
	return nil
}

func (e *Emitter) Result(id string, v any) error {
	line, err := e.encode(map[string]any{"t": "res", "id": id, "result": v})
	if err != nil {
		return err
	}
	if len(line) > MaxReply { // the mod would drop the line and the call would time out
		return e.Fail(id, Errf("reply_too_large", "the answer is too large to send"))
	}
	return e.write(line)
}

func (e *Emitter) Fail(id string, err *Error) error {
	return e.Emit(map[string]any{"t": "res", "id": id, "error": map[string]string{
		"code": untrusted.Clean(err.Code, 40), "message": untrusted.Clean(err.Message, 300),
	}})
}

func (e *Emitter) Job(job any) error {
	return e.Emit(map[string]any{"t": "job", "job": job})
}

type Handler func(ctx context.Context, params json.RawMessage) (any, error)

const (
	MaxLine    = 1 << 20
	MaxPending = 8
)

// Server reads requests {"id","method","params"} line by line and answers each with one "res" event.
type Server struct {
	// Log receives the detail of internal errors, which never reach the caller. Nil drops it.
	Log func(msg string)
	e   *Emitter
	h   map[string]Handler
}

func NewServer(e *Emitter) *Server { return &Server{e: e, h: map[string]Handler{}} }

// Handle registers a method. Register everything before Serve.
func (s *Server) Handle(method string, h Handler) { s.h[method] = h }

type request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// Serve returns nil when r reaches EOF (the parent closed its pipe: the helper should stop).
func (s *Server) Serve(ctx context.Context, r io.Reader) error {
	br := bufio.NewReaderSize(r, 64<<10)
	sem := make(chan struct{}, MaxPending)
	var wg sync.WaitGroup
	defer wg.Wait()
	// Runs before wg.Wait: handlers blocked on ctx must be released when the input ends.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	for {
		line, tooLong, err := readLine(br)
		if len(line) > 0 || tooLong {
			s.dispatch(ctx, line, tooLong, sem, &wg)
		}
		if err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
	}
}

func (s *Server) dispatch(ctx context.Context, line []byte, tooLong bool, sem chan struct{}, wg *sync.WaitGroup) {
	if tooLong {
		_ = s.e.Fail("", Errf("bad_request", "request line over %d bytes", MaxLine))
		return
	}
	var req request
	if json.Unmarshal(line, &req) != nil || req.ID == "" || req.Method == "" || len(req.ID) > 64 || hasControl(req.ID) {
		_ = s.e.Fail("", Errf("bad_request", "a request is {id, method, params}"))
		return
	}
	h, ok := s.h[req.Method]
	if !ok {
		_ = s.e.Fail(req.ID, Errf("unknown_method", "unknown method"))
		return
	}
	select {
	case sem <- struct{}{}:
	default:
		_ = s.e.Fail(req.ID, Errf("busy", "too many requests in flight"))
		return
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer func() { <-sem }()
		defer func() {
			if r := recover(); r != nil {
				_ = s.e.Fail(req.ID, Errf("internal", "handler panic"))
			}
		}()
		res, err := h(ctx, req.Params)
		if err != nil {
			if re, ok := err.(*Error); ok {
				_ = s.e.Fail(req.ID, re)
			} else {
				if s.Log != nil {
					s.Log("request " + req.Method + " failed: " + err.Error())
				}
				_ = s.e.Fail(req.ID, Errf("internal", "internal error"))
			}
			return
		}
		if err := s.e.Result(req.ID, res); err != nil {
			_ = s.e.Fail(req.ID, Errf("internal", "result not encodable"))
		}
	}()
}

// readLine returns one line without its newline. A line longer than MaxLine is consumed whole and reported as tooLong.
func readLine(br *bufio.Reader) (line []byte, tooLong bool, err error) {
	for {
		part, isPrefix, err := br.ReadLine()
		if err != nil {
			return line, tooLong, err
		}
		if !tooLong {
			if len(line)+len(part) > MaxLine {
				tooLong, line = true, nil
			} else {
				line = append(line, part...)
			}
		}
		if !isPrefix {
			return line, tooLong, nil
		}
	}
}

func hasControl(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}
