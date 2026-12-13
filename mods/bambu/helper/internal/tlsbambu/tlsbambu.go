// Package tlsbambu builds the TLS config for MQTT and FTPS: the printer's certificate has
// CN = serial and no SAN, which Go's hostname check ignores since 1.15. So the standard check is
// turned off and replaced, never skipped: chain against the embedded Bambu CA, then CN == serial.
package tlsbambu

import (
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"errors"
	"fmt"
)

//go:embed bambu_ca.crt
var caPEM []byte

func BambuPool() (*x509.CertPool, error) {
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, errors.New("embedded Bambu CA does not parse")
	}
	return pool, nil
}

// Config returns a client config that verifies the chain against roots and the leaf CN against serial.
// InsecureSkipVerify is only set together with VerifyConnection: there is no path without verification.
func Config(serial string, roots *x509.CertPool) *tls.Config {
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
				return errors.New("printer certificate CN does not match the configured serial")
			}
			return nil
		},
	}
}
