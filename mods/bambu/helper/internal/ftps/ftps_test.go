package ftps

import (
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

const serial = "01P00A123456"
const pass = "12345678"

// server is an implicit-FTPS fake with the printer's habit: a data connection that does not resume the control
// session is refused.
type server struct {
	addr       string
	mu         sync.Mutex
	stored     map[string][]byte
	resumed    []bool
	logins     []string
	advertise  string // host written in the 227 answer ("" = the real one)
	noTickets  bool
	stall      time.Duration // wait this long before the 226
	sizeSkew   int64         // added to the size SIZE reports
	maxVersion uint16
	dataCert   *tls.Certificate // when set, the data port presents this certificate on a fresh TLS config (no shared tickets)
}

func start(t *testing.T, ca *tlsbambu.TestCA, cn string, mod func(*server)) *server {
	t.Helper()
	leaf, err := ca.Leaf(cn)
	if err != nil {
		t.Fatal(err)
	}
	s := &server{stored: map[string][]byte{}}
	if mod != nil {
		mod(s)
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{leaf}, SessionTicketsDisabled: s.noTickets}
	if s.maxVersion != 0 {
		cfg.MaxVersion = s.maxVersion
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.addr = ln.Addr().String()
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go s.control(c, cfg)
		}
	}()
	return s
}

func (s *server) control(c net.Conn, cfg *tls.Config) {
	defer c.Close()
	say := func(f string, a ...any) { fmt.Fprintf(c, f+"\r\n", a...) }
	say("220 fake printer")
	var dl net.Listener
	buf := make([]byte, 1024)
	var user string
	for {
		_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
		n, err := c.Read(buf)
		if err != nil {
			return
		}
		line := strings.TrimSpace(string(buf[:n]))
		verb, arg, _ := strings.Cut(line, " ")
		switch verb {
		case "USER":
			user = arg
			say("331 pass")
		case "PASS":
			s.mu.Lock()
			s.logins = append(s.logins, user)
			s.mu.Unlock()
			if user == "bblp" && arg == pass {
				say("230 ok")
			} else {
				say("530 no")
			}
		case "PBSZ", "PROT", "TYPE":
			say("200 ok")
		case "PASV":
			dl, _ = net.Listen("tcp", "127.0.0.1:0")
			port := dl.Addr().(*net.TCPAddr).Port
			host := "127,0,0,1"
			if s.advertise != "" {
				host = s.advertise
			}
			say("227 Entering Passive Mode (%s,%d,%d)", host, port/256, port%256)
		case "STOR":
			dc, err := dl.Accept()
			if err != nil {
				say("425 no data")
				continue
			}
			dcfg := cfg
			if s.dataCert != nil {
				dcfg = &tls.Config{Certificates: []tls.Certificate{*s.dataCert}}
			}
			tc := tls.Server(dc, dcfg)
			if err := tc.Handshake(); err != nil {
				say("425 tls")
				continue
			}
			resumed := tc.ConnectionState().DidResume
			s.mu.Lock()
			s.resumed = append(s.resumed, resumed)
			s.mu.Unlock()
			if !resumed {
				tc.Close()
				say("425 session not reused")
				continue
			}
			say("150 go")
			b, _ := io.ReadAll(tc)
			// Like the real printer: no 226 until the TCP connection itself is closed by the client (a TLS
			// close_notify alone is not enough).
			_ = dc.SetReadDeadline(time.Now().Add(2 * time.Second))
			if _, err := io.Copy(io.Discard, dc); err != nil {
				say("426 data connection not closed")
				tc.Close()
				continue
			}
			tc.Close()
			s.mu.Lock()
			s.stored[arg] = b
			s.mu.Unlock()
			time.Sleep(s.stall)
			say("226 done")
		case "SIZE":
			s.mu.Lock()
			b, ok := s.stored[arg]
			s.mu.Unlock()
			if ok {
				say("213 %d", int64(len(b))+s.sizeSkew)
			} else {
				say("550 none")
			}
		case "QUIT":
			say("221 bye")
			return
		default:
			say("502 no")
		}
	}
}

func opts(t *testing.T, ca *tlsbambu.TestCA, addr string) Options {
	t.Helper()
	cfg, err := tlsbambu.Config(serial, ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return Options{Addr: addr, User: "bblp", Password: pass, TLS: cfg, ServerName: serial, Timeout: 5 * time.Second}
}

func newCA(t *testing.T) *tlsbambu.TestCA {
	t.Helper()
	ca, err := tlsbambu.NewTestCA()
	if err != nil {
		t.Fatal(err)
	}
	return ca
}

func TestStoreResumesTheSessionOnTheDataChannel(t *testing.T) {
	for _, v := range []uint16{tls.VersionTLS12, tls.VersionTLS13} {
		t.Run(tls.VersionName(v), func(t *testing.T) {
			ca := newCA(t)
			s := start(t, ca, serial, func(s *server) { s.maxVersion = v })
			c, err := Dial(context.Background(), opts(t, ca, s.addr))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			data := bytes.Repeat([]byte("0123456789"), 40_000) // 400 kB: several writes
			var last int64
			if err := c.Store(context.Background(), "bambu-1.3mf", bytes.NewReader(data), int64(len(data)), func(n int64) { last = n }); err != nil {
				t.Fatal(err)
			}
			if last != int64(len(data)) || !bytes.Equal(s.stored["bambu-1.3mf"], data) {
				t.Fatalf("progress %d, stored %d bytes", last, len(s.stored["bambu-1.3mf"]))
			}
			if len(s.resumed) != 1 || !s.resumed[0] {
				t.Fatalf("data channel resumed: %v", s.resumed)
			}
			if n, err := c.Size("bambu-1.3mf"); err != nil || n != int64(len(data)) {
				t.Fatalf("size %d %v", n, err)
			}
		})
	}
}

func TestStoreRefusesWhenTheServerDoesNotResume(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, func(s *server) { s.noTickets = true; s.maxVersion = tls.VersionTLS12 })
	c, err := Dial(context.Background(), opts(t, ca, s.addr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	err = c.Store(context.Background(), "a.3mf", strings.NewReader("x"), 1, nil)
	if err == nil || !strings.Contains(err.Error(), "did not resume") {
		t.Fatalf("want a refusal to send over an unresumed channel, got %v", err)
	}
	if len(s.stored) != 0 {
		t.Fatal("nothing may be stored")
	}
}

func TestLoginAndTLSFailuresNeverEchoThePassword(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, nil)
	o := opts(t, ca, s.addr)
	o.Password = "WRONGCODE9"
	_, err := Dial(context.Background(), o)
	if err == nil || strings.Contains(err.Error(), "WRONGCODE9") || strings.Contains(err.Error(), pass) {
		t.Fatalf("login failure: %v", err)
	}
	// Wrong CN: the printer is not the configured one. Wrong CA: not a printer at all.
	bad := start(t, ca, "99X99X999999", nil)
	if _, err := Dial(context.Background(), opts(t, ca, bad.addr)); err == nil {
		t.Fatal("a certificate for another serial must be refused")
	}
	other := newCA(t)
	foreign := start(t, other, serial, nil)
	if _, err := Dial(context.Background(), opts(t, ca, foreign.addr)); err == nil {
		t.Fatal("a certificate from another CA must be refused")
	}
	if len(bad.logins)+len(foreign.logins) != 0 {
		t.Fatal("no credentials may be sent to a server that failed verification")
	}
}

func TestPASVAddressIsIgnored(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, func(s *server) { s.advertise = "10,9,9,9" })
	c, err := Dial(context.Background(), opts(t, ca, s.addr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err := c.Store(context.Background(), "a.3mf", strings.NewReader("abc"), 3, nil); err != nil {
		t.Fatalf("the data connection must go to the control host: %v", err)
	}
}

func TestStoreRefusals(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, nil)
	c, err := Dial(context.Background(), opts(t, ca, s.addr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	for _, n := range []string{"", "../x.3mf", "a b.3mf", ".hidden", "a/b.3mf", strings.Repeat("a", 65)} {
		if err := c.Store(context.Background(), n, strings.NewReader("x"), 1, nil); err == nil {
			t.Errorf("name %q must be refused", n)
		}
	}
	if err := c.Store(context.Background(), "short.3mf", strings.NewReader("abc"), 10, nil); err == nil {
		t.Error("a short read must fail")
	}
}

func TestDataPort(t *testing.T) {
	if p, err := dataPort("Entering Passive Mode (1,2,3,4,19,136)"); err != nil || p != 5000 {
		t.Fatal(p, err)
	}
	for _, bad := range []string{"", "no numbers", "(1,2,3,4,300,1)", "(1,2,3,4,3,232)"} {
		if _, err := dataPort(bad); err == nil {
			t.Errorf("%q must fail", bad)
		}
	}
}

func TestStoreFailsWhenThePrinterStoredAnotherSize(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, func(s *server) { s.sizeSkew = -1 })
	c, err := Dial(context.Background(), opts(t, ca, s.addr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	err = c.Store(context.Background(), "bambu-1.3mf", bytes.NewReader([]byte("abcdef")), 6, nil)
	if err == nil || !strings.Contains(err.Error(), "stored") {
		t.Fatalf("a size mismatch must fail: %v", err)
	}
}

func TestCancelledContextEndsAnUploadAtOnce(t *testing.T) {
	ca := newCA(t)
	s := start(t, ca, serial, func(s *server) { s.stall = 2 * time.Second }) // the 226 comes late
	ctx, cancel := context.WithCancel(context.Background())
	c, err := Dial(ctx, opts(t, ca, s.addr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	done := make(chan error, 1)
	go func() { done <- c.Store(ctx, "bambu-1.3mf", bytes.NewReader([]byte("abcdef")), 6, nil) }()
	time.Sleep(300 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a cancelled upload must fail")
		}
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("the upload did not stop on cancel")
	}
}

func TestDataChannelWithAWrongCertificateIsRefused(t *testing.T) {
	ca := newCA(t)
	wrongCN, err := ca.Leaf("99X99X999999")
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := newCA(t).Leaf(serial)
	if err != nil {
		t.Fatal(err)
	}
	for name, cert := range map[string]tls.Certificate{"wrong CN": wrongCN, "untrusted chain": foreign} {
		t.Run(name, func(t *testing.T) {
			s := start(t, ca, serial, func(s *server) { s.dataCert = &cert })
			c, err := Dial(context.Background(), opts(t, ca, s.addr))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			err = c.Store(context.Background(), "a.3mf", strings.NewReader("secret-bytes"), 12, nil)
			if err == nil || !strings.Contains(err.Error(), "data tls") {
				t.Fatalf("want a data tls refusal, got %v", err)
			}
			if len(s.stored) != 0 {
				t.Fatal("nothing may be stored")
			}
		})
	}
}

func TestDialRefusesANilTLSConfig(t *testing.T) {
	if _, err := Dial(context.Background(), Options{Addr: "127.0.0.1:1", User: "bblp", Password: pass, ServerName: serial}); err == nil || !strings.Contains(err.Error(), "TLS") {
		t.Fatalf("want an error for a missing TLS config, got %v", err)
	}
}
