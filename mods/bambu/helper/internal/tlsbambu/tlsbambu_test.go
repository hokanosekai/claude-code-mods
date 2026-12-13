package tlsbambu

import (
	"crypto/tls"
	"strings"
	"testing"
)

// serve accepts TLS handshakes with cert and returns the listener address.
func serve(t *testing.T, cert tls.Certificate) string {
	t.Helper()
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.(*tls.Conn).Handshake()
			c.Close()
		}
	}()
	return ln.Addr().String()
}

func dial(addr string, cfg *tls.Config) error {
	c, err := tls.Dial("tcp", addr, cfg)
	if err != nil {
		return err
	}
	return c.Close()
}

func TestAcceptsRightCAAndCN(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, _ := ca.Leaf("01P00A123456")
	if err := dial(serve(t, leaf), Config("01P00A123456", ca.Pool)); err != nil {
		t.Fatalf("expected success, got %v", err)
	}
}

func TestRefusesWrongCN(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, _ := ca.Leaf("01P00AOTHER0")
	err := dial(serve(t, leaf), Config("01P00A123456", ca.Pool))
	if err == nil {
		t.Fatal("wrong CN accepted")
	}
	if strings.Contains(err.Error(), "01P00A123456") || strings.Contains(err.Error(), "01P00AOTHER0") {
		t.Fatalf("CN mismatch error leaks a serial: %v", err)
	}
}

func TestRefusesWrongCA(t *testing.T) {
	ca, _ := NewTestCA()
	other, _ := NewTestCA()
	leaf, _ := other.Leaf("01P00A123456")
	if err := dial(serve(t, leaf), Config("01P00A123456", ca.Pool)); err == nil {
		t.Fatal("wrong CA accepted")
	}
}

func TestEmbeddedCAParses(t *testing.T) {
	pool, err := BambuPool()
	if err != nil || pool == nil {
		t.Fatalf("embedded CA: %v", err)
	}
}
