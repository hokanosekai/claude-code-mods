package tlsbambu

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"time"
)

// TestCA is a throwaway CA for tests: it signs leaf certificates the way a Bambu printer presents
// them (CN = serial, no SAN).
//
// TEST-ONLY: it is exported because the bridge package's tests need it from another package.
// Nothing outside *_test.go files may call it; it is never used at run time.
type TestCA struct {
	Cert *x509.Certificate
	DER  []byte
	Key  *ecdsa.PrivateKey
	Pool *x509.CertPool
}

func newCA(cn string, parent *TestCA) (*TestCA, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	tpl := &x509.Certificate{
		SerialNumber:          big.NewInt(time.Now().UnixNano()),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		KeyUsage:              x509.KeyUsageCertSign,
		BasicConstraintsValid: true,
	}
	signer, signKey := tpl, key
	if parent != nil {
		signer, signKey = parent.Cert, parent.Key
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, signer, &key.PublicKey, signKey)
	if err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return &TestCA{Cert: cert, DER: der, Key: key, Pool: pool}, nil
}

func NewTestCA() (*TestCA, error) { return newCA("Test BBL CA", nil) }

// Sub returns an intermediate CA signed by ca.
func (ca *TestCA) Sub(cn string) (*TestCA, error) { return newCA(cn, ca) }

// LeafValid returns a server certificate with CN = cn, no SAN and the given validity.
func (ca *TestCA) LeafValid(cn string, from, to time.Time) (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    from,
		NotAfter:     to,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, ca.Cert, &key.PublicKey, ca.Key)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}

// Leaf returns a server certificate with CN = cn and no SAN.
func (ca *TestCA) Leaf(cn string) (tls.Certificate, error) {
	return ca.LeafValid(cn, time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
}

// LeafWithChain is Leaf, with ca's own certificate appended to the presented chain.
func (ca *TestCA) LeafWithChain(cn string) (tls.Certificate, error) {
	c, err := ca.Leaf(cn)
	if err != nil {
		return c, err
	}
	c.Certificate = append(c.Certificate, ca.DER)
	return c, nil
}
