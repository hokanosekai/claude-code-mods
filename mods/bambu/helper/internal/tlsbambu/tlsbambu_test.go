package tlsbambu

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"strings"
	"testing"
	"time"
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
	if err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca)); err != nil {
		t.Fatalf("expected success, got %v", err)
	}
}

func TestRefusesWrongCN(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, _ := ca.Leaf("01P00AOTHER0")
	err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca))
	if err == nil {
		t.Fatal("wrong CN accepted")
	}
	if !errors.Is(err, ErrSerialMismatch) {
		t.Fatalf("want ErrSerialMismatch, got %v", err)
	}
	if strings.Contains(err.Error(), "01P00A123456") || strings.Contains(err.Error(), "01P00AOTHER0") {
		t.Fatalf("CN mismatch error leaks a serial: %v", err)
	}
}

func TestRefusesWrongCA(t *testing.T) {
	ca, _ := NewTestCA()
	other, _ := NewTestCA()
	leaf, _ := other.Leaf("01P00A123456")
	if err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca)); err == nil {
		t.Fatal("wrong CA accepted")
	}
}

func TestEmbeddedCAParses(t *testing.T) {
	pool, err := BambuPool()
	if err != nil || pool == nil {
		t.Fatalf("embedded CA: %v", err)
	}
}

func mustCfg(t *testing.T, serial string, ca *TestCA) *tls.Config {
	t.Helper()
	cfg, err := Config(serial, ca.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestConfigRefusesBadSerial(t *testing.T) {
	ca, _ := NewTestCA()
	for _, s := range []string{"", "01P00A-123", "01P00A 123", "é1P00A123456", strings.Repeat("A", 65)} {
		if _, err := Config(s, ca.Pool); err == nil {
			t.Fatalf("serial %q accepted", s)
		}
	}
	if _, err := Config("01P00A123456", ca.Pool); err != nil {
		t.Fatal(err)
	}
}

func TestEmptyCNLeafNeverVerifies(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, _ := ca.Leaf("")
	if cfg, err := Config("", ca.Pool); err == nil {
		if dial(serve(t, leaf), cfg) == nil {
			t.Fatal("empty serial matched an empty CN")
		}
	}
}

func TestAcceptsLeafBehindIntermediate(t *testing.T) {
	ca, _ := NewTestCA()
	inter, err := ca.Sub("Test BBL Intermediate")
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := inter.LeafWithChain("01P00A123456")
	if err != nil {
		t.Fatal(err)
	}
	if err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca)); err != nil {
		t.Fatalf("expected success, got %v", err)
	}
}

func TestRefusesExpiredLeaf(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, err := ca.LeafValid("01P00A123456", time.Now().Add(-3*time.Hour), time.Now().Add(-2*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca)); err == nil {
		t.Fatal("expired leaf accepted")
	}
}

func TestRefusesCNDifferingByCase(t *testing.T) {
	ca, _ := NewTestCA()
	leaf, _ := ca.Leaf("01p00a123456")
	if err := dial(serve(t, leaf), mustCfg(t, "01P00A123456", ca)); err == nil {
		t.Fatal("case-different CN accepted")
	}
}

func TestEmbeddedCAProvenance(t *testing.T) {
	want := map[string]bool{
		"e98f19578b3f124ace6b8a247ffeda52dc99c89fd4e7d20c82829977b7f33502": true,
		"1f99d846718c8d333ac319cb8e70919ab63236090fbadde909ba4a6f0867a683": true,
		"3d13019b45a4fa8a6cb8dc0fd7becbb19bb2bf0c2fcb9434a9345fa58680da0b": true,
		"e898483224f9092f575d627433bb21ed9d125a77e3635b0da6fc18fe850a02d7": true,
		"030bca81cece18b7eff3cfd2b75d09d3efca893bc069609e37fa04257fe4d840": true,
	}
	rest := caPEM
	n := 0
	for {
		var b *pem.Block
		b, rest = pem.Decode(rest)
		if b == nil {
			break
		}
		cert, err := x509.ParseCertificate(b.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		n++
		if len(cert.Subject.Organization) != 1 || !strings.HasPrefix(cert.Subject.Organization[0], "BBL Technologies") {
			t.Fatalf("unexpected O: %v", cert.Subject.Organization)
		}
		if !strings.HasPrefix(cert.Subject.CommonName, "BBL CA") {
			t.Fatalf("unexpected CN: %s", cert.Subject.CommonName)
		}
		fp := sha256.Sum256(b.Bytes)
		hexfp := hex.EncodeToString(fp[:])
		if !want[hexfp] {
			t.Fatalf("unpinned certificate %s", hexfp)
		}
		delete(want, hexfp)
	}
	if n != 5 || len(want) != 0 {
		t.Fatalf("found %d certs, %d pins unmatched", n, len(want))
	}
}
