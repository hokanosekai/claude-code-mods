// Package tlsbambu builds the TLS config for MQTT and FTPS: the printer's certificate has
// CN = serial and no SAN, which Go's hostname check ignores since 1.15. So the standard check is
// turned off and replaced, never skipped: chain against the embedded Bambu CA, then CN == serial.
//
// Provenance of bambu_ca.crt: resources/cert/printer.cer of the Bambu Studio AppImage
// v02.07.00.55 (BambuStudio_ubuntu-22.04-v02.07.00.55-20260514170313), 5 certificates, copied
// as is. They are the roots Bambu Studio itself trusts for printer connections: the legacy
// "BBL CA" root and the "BBL CA2 RSA" and "BBL CA2 ECC" CAs, each both self-signed (trust
// anchors) and cross-signed by "BBL CA". All 5 are kept as anchors so a printer chain built
// on either generation verifies. The fingerprints are pinned in tlsbambu_test.go.
package tlsbambu

import (
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"errors"
	"fmt"
)

// ErrSerialMismatch: the printer certificate CN is not the configured serial. The text never carries either.
var ErrSerialMismatch = errors.New("printer certificate CN does not match the configured serial")

//go:embed bambu_ca.crt
var caPEM []byte

func BambuPool() (*x509.CertPool, error) {
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, errors.New("embedded Bambu CA does not parse")
	}
	return pool, nil
}

// validSerial: 1 to 64 ASCII letters or digits. An empty serial must never verify.
func validSerial(s string) bool {
	if len(s) < 1 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z') {
			return false
		}
	}
	return true
}

// Config returns a client config that verifies the chain against roots and the leaf CN against serial.
// InsecureSkipVerify is only set together with VerifyConnection: there is no path without verification.
// It refuses a serial that is empty or not 1..64 ASCII alphanumerics (the error does not echo it).
func Config(serial string, roots *x509.CertPool) (*tls.Config, error) {
	if !validSerial(serial) {
		return nil, errors.New("invalid printer serial")
	}
	return &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("printer presented no certificate")
			}
			leaf := cs.PeerCertificates[0]
			inter := x509.NewCertPool()
			for _, c := range cs.PeerCertificates[1:] {
				inter.AddCert(c)
			}
			if _, err := leaf.Verify(x509.VerifyOptions{
				Roots:         roots,
				Intermediates: inter,
				KeyUsages:     []x509.ExtKeyUsage{x509.ExtKeyUsageAny},
			}); err != nil {
				return fmt.Errorf("printer certificate chain: %w", err)
			}
			if leaf.Subject.CommonName != serial {
				return ErrSerialMismatch
			}
			return nil
		},
	}, nil
}
