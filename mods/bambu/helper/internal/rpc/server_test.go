package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/redact"
)

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) lines() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(s.b.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			panic(l)
		}
		out = append(out, m)
	}
	return out
}

func serve(t *testing.T, input string, setup func(*Server)) []map[string]any {
	t.Helper()
	var out syncBuf
	s := NewServer(New(&out, redact.New("SECRET99")))
	setup(s)
	if err := s.Serve(context.Background(), strings.NewReader(input)); err != nil {
		t.Fatal(err)
	}
	return out.lines()
}

func byID(ls []map[string]any) map[string]map[string]any {
	m := map[string]map[string]any{}
	for _, l := range ls {
		m[l["id"].(string)] = l
	}
	return m
}

func TestServerAnswersResultsAndErrors(t *testing.T) {
	ls := serve(t, strings.Join([]string{
		`{"id":"1","method":"echo","params":{"x":1}}`,
		`{"id":"2","method":"refuse"}`,
		`{"id":"3","method":"boom"}`,
		`{"id":"4","method":"nope"}`,
		`{"id":"5","method":"leak"}`,
		`{"id":"6","method":"panic"}`,
	}, "\n")+"\n", func(s *Server) {
		s.Handle("echo", func(_ context.Context, p json.RawMessage) (any, error) { return json.RawMessage(p), nil })
		s.Handle("refuse", func(context.Context, json.RawMessage) (any, error) { return nil, Errf("bad_params", "no\nnewline") })
		s.Handle("boom", func(context.Context, json.RawMessage) (any, error) { return nil, errors.New("disk on fire") })
		s.Handle("leak", func(context.Context, json.RawMessage) (any, error) {
			return map[string]string{"v": "code SECRET99"}, nil
		})
		s.Handle("panic", func(context.Context, json.RawMessage) (any, error) { panic("x") })
	})
	m := byID(ls)
	if m["1"]["t"] != "res" || m["1"]["result"].(map[string]any)["x"] != float64(1) {
		t.Fatalf("echo: %v", m["1"])
	}
	if e := m["2"]["error"].(map[string]any); e["code"] != "bad_params" || e["message"] != "no newline" {
		t.Fatalf("refuse: %v", m["2"])
	}
	if e := m["3"]["error"].(map[string]any); e["code"] != "internal" || e["message"] != "erreur interne" {
		t.Fatalf("boom: %v", m["3"])
	}
	if e := m["4"]["error"].(map[string]any); e["code"] != "unknown_method" {
		t.Fatalf("unknown: %v", m["4"])
	}
	if m["5"]["result"].(map[string]any)["v"] != "code ***" {
		t.Fatalf("secrets must be masked in results: %v", m["5"])
	}
	if e := m["6"]["error"].(map[string]any); e["code"] != "internal" {
		t.Fatalf("panic: %v", m["6"])
	}
}

func TestServerBadLines(t *testing.T) {
	long := `{"id":"9","method":"echo","params":"` + strings.Repeat("a", MaxLine) + `"}`
	ls := serve(t, "not json\n{\"id\":\"\",\"method\":\"echo\"}\n"+long+"\n{\"id\":\"7\",\"method\":\"echo\"}\n", func(s *Server) {
		s.Handle("echo", func(context.Context, json.RawMessage) (any, error) { return "ok", nil })
	})
	if len(ls) != 4 {
		t.Fatalf("%d lines: %v", len(ls), ls)
	}
	for _, l := range ls[:3] {
		if l["error"].(map[string]any)["code"] != "bad_request" {
			t.Fatalf("want bad_request: %v", l)
		}
	}
	if ls[3]["id"] != "7" || ls[3]["result"] != "ok" {
		t.Fatalf("the line after a runaway line must still be served: %v", ls[3])
	}
}

func TestServerRefusesWhenTooManyInFlight(t *testing.T) {
	release := make(chan struct{})
	var in strings.Builder
	for i := 0; i < MaxPending+2; i++ {
		in.WriteString(`{"id":"` + string(rune('a'+i)) + `","method":"slow"}` + "\n")
	}
	var out syncBuf
	s := NewServer(New(&out, nil))
	started := make(chan struct{}, MaxPending)
	s.Handle("slow", func(context.Context, json.RawMessage) (any, error) {
		started <- struct{}{}
		<-release
		return "done", nil
	})
	done := make(chan struct{})
	go func() { s.Serve(context.Background(), strings.NewReader(in.String())); close(done) }()
	for i := 0; i < MaxPending; i++ {
		<-started
	}
	// the two extra requests are refused at once, while the first eight are still held
	for tries := 0; tries < 200 && len(out.lines()) < 2; tries++ {
		time.Sleep(10 * time.Millisecond)
	}
	close(release)
	<-done
	busy := 0
	for _, l := range out.lines() {
		if e, ok := l["error"].(map[string]any); ok && e["code"] == "busy" {
			busy++
		}
	}
	if busy != 2 {
		t.Fatalf("busy answers: %d of %d lines", busy, len(out.lines()))
	}
}

// The parent closing its end of the pipe is how a helper learns it must stop: Serve returns at EOF, and
// only then, so a quiet parent does not end the helper.
func TestServeReturnsAtEOFAndNotBefore(t *testing.T) {
	pr, pw := io.Pipe()
	var out syncBuf
	s := NewServer(New(&out, nil))
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	select {
	case <-done:
		t.Fatal("Serve returned before EOF")
	case <-time.After(100 * time.Millisecond):
	}
	pw.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Serve did not return at EOF")
	}
}

func TestEmitterJobEvent(t *testing.T) {
	var b bytes.Buffer
	if err := New(&b, redact.New("SECRET99")).Job(map[string]any{"jobId": "j1", "message": "SECRET99"}); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(b.String()) != `{"job":{"jobId":"j1","message":"***"},"t":"job"}` {
		t.Fatal(b.String())
	}
}

func TestServeCancelsHandlersAtEOF(t *testing.T) {
	var out syncBuf
	s := NewServer(New(&out, redact.New("SECRET99")))
	s.Handle("wait", func(ctx context.Context, _ json.RawMessage) (any, error) { <-ctx.Done(); return nil, ctx.Err() })
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), strings.NewReader(`{"id":"1","method":"wait"}`+"\n")) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Serve hangs on a handler that waits for its context")
	}
}

func TestInternalErrorsAreLoggedNotEchoed(t *testing.T) {
	var logged []string
	var out syncBuf
	s := NewServer(New(&out, redact.New("SECRET99")))
	s.Log = func(m string) { logged = append(logged, m) }
	s.Handle("boom", func(context.Context, json.RawMessage) (any, error) {
		return nil, errors.New("open /home/x/secret: disk on fire")
	})
	if err := s.Serve(context.Background(), strings.NewReader(`{"id":"3","method":"boom"}`+"\n")); err != nil {
		t.Fatal(err)
	}
	e := byID(out.lines())["3"]["error"].(map[string]any)
	if e["code"] != "internal" || e["message"] != "erreur interne" || strings.Contains(e["message"].(string), "disk") {
		t.Fatalf("reply: %v", e)
	}
	if len(logged) != 1 || !strings.Contains(logged[0], "disk on fire") {
		t.Fatalf("log: %v", logged)
	}
}

func TestBadIDsAreRefused(t *testing.T) {
	ls := serve(t, strings.Join([]string{
		`{"id":"` + strings.Repeat("a", 65) + `","method":"echo"}`,
		`{"id":"a\u0001b","method":"echo"}`,
		`{"id":"ok","method":"echo"}`,
	}, "\n")+"\n", func(s *Server) {
		s.Handle("echo", func(context.Context, json.RawMessage) (any, error) { return 1, nil })
	})
	bad := 0
	for _, l := range ls {
		if e, ok := l["error"].(map[string]any); ok && e["code"] == "bad_request" {
			bad++
		}
	}
	if bad != 2 || byID(ls)["ok"]["result"] != float64(1) {
		t.Fatalf("got %v", ls)
	}
}
