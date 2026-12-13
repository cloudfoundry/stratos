package vulnscan

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// testCA is a CA made for a test, which signs client certificates.
type testCA struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func newCA(t *testing.T) testCA {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "test client CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	require.NoError(t, err)
	cert, err := x509.ParseCertificate(der)
	require.NoError(t, err)
	return testCA{cert: cert, key: key}
}

// writePair writes a client certificate for cn, signed by the CA, and its
// key as PEM files in dir, named after name; an existing pair is replaced.
func (ca testCA) writePair(t *testing.T, dir, name, cn string) (certFile, keyFile string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &key.PublicKey, ca.key)
	require.NoError(t, err)
	keyDER, err := x509.MarshalECPrivateKey(key)
	require.NoError(t, err)
	certFile = filepath.Join(dir, name+".crt")
	keyFile = filepath.Join(dir, name+".key")
	require.NoError(t, os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600))
	require.NoError(t, os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600))
	return certFile, keyFile
}

func (ca testCA) pool() *x509.CertPool {
	pool := x509.NewCertPool()
	pool.AddCert(ca.cert)
	return pool
}

func envOf(vars map[string]string) func(string) string {
	return func(name string) string { return vars[name] }
}

// mtlsServer requires a client certificate signed by ca and answers with
// its common name.
func mtlsServer(t *testing.T, ca testCA) *httptest.Server {
	t.Helper()
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.TLS.PeerCertificates[0].Subject.CommonName)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: ca.pool()}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// presented makes a new TLS connection to s with the callback and returns
// the common name the server saw.
func presented(t *testing.T, s *httptest.Server, cb func(*tls.CertificateRequestInfo) (*tls.Certificate, error)) (string, error) {
	t.Helper()
	roots := x509.NewCertPool()
	roots.AddCert(s.Certificate())
	client := &http.Client{Transport: &http.Transport{
		TLSClientConfig:   &tls.Config{RootCAs: roots, GetClientCertificate: cb},
		DisableKeepAlives: true,
	}}
	res, err := client.Get(s.URL)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return string(b), err
}

func TestInstanceIdentityPreferred(t *testing.T) {
	ca, dir := newCA(t), t.TempDir()
	instCert, instKey := ca.writePair(t, dir, "instance", "instance identity")
	cfgCert, cfgKey := ca.writePair(t, dir, "configured", "configured pair")
	cb := clientCertificate(envOf(map[string]string{
		"CF_INSTANCE_CERT":          instCert,
		"CF_INSTANCE_KEY":           instKey,
		"VULNSCAN_CLIENT_CERT_FILE": cfgCert,
		"VULNSCAN_CLIENT_KEY_FILE":  cfgKey,
	}))
	cn, err := presented(t, mtlsServer(t, ca), cb)
	require.NoError(t, err)
	require.Equal(t, "instance identity", cn)
}

func TestConfiguredPairUsedOffCF(t *testing.T) {
	ca, dir := newCA(t), t.TempDir()
	cfgCert, cfgKey := ca.writePair(t, dir, "configured", "configured pair")
	cb := clientCertificate(envOf(map[string]string{
		"VULNSCAN_CLIENT_CERT_FILE": cfgCert,
		"VULNSCAN_CLIENT_KEY_FILE":  cfgKey,
	}))
	cn, err := presented(t, mtlsServer(t, ca), cb)
	require.NoError(t, err)
	require.Equal(t, "configured pair", cn)

	// A configured pair that cannot be read fails the handshake.
	broken := clientCertificate(envOf(map[string]string{
		"VULNSCAN_CLIENT_CERT_FILE": filepath.Join(dir, "missing.crt"),
		"VULNSCAN_CLIENT_KEY_FILE":  cfgKey,
	}))
	_, err = broken(&tls.CertificateRequestInfo{})
	require.Error(t, err)
	_, err = presented(t, mtlsServer(t, ca), broken)
	require.Error(t, err)

	// So does half a pair.
	half := clientCertificate(envOf(map[string]string{"VULNSCAN_CLIENT_CERT_FILE": cfgCert}))
	_, err = half(&tls.CertificateRequestInfo{})
	require.Error(t, err)

	// And a key that does not match the certificate.
	_, otherKey := ca.writePair(t, dir, "other", "other")
	mismatched := clientCertificate(envOf(map[string]string{
		"VULNSCAN_CLIENT_CERT_FILE": cfgCert,
		"VULNSCAN_CLIENT_KEY_FILE":  otherKey,
	}))
	_, err = mismatched(&tls.CertificateRequestInfo{})
	require.Error(t, err)
}

func TestCertificateReloadedOnChange(t *testing.T) {
	ca, dir := newCA(t), t.TempDir()
	certFile, keyFile := ca.writePair(t, dir, "instance", "first")
	cb := clientCertificate(envOf(map[string]string{"CF_INSTANCE_CERT": certFile, "CF_INSTANCE_KEY": keyFile}))
	s := mtlsServer(t, ca)

	cn, err := presented(t, s, cb)
	require.NoError(t, err)
	require.Equal(t, "first", cn)

	// The platform rotates the pair in place.
	ca.writePair(t, dir, "instance", "second")
	later := time.Now().Add(2 * time.Second)
	require.NoError(t, os.Chtimes(certFile, later, later))
	require.NoError(t, os.Chtimes(keyFile, later, later))

	cn, err = presented(t, s, cb)
	require.NoError(t, err)
	require.Equal(t, "second", cn)
}

func TestNoCertificateConfigured(t *testing.T) {
	cb := clientCertificate(envOf(nil))
	cert, err := cb(&tls.CertificateRequestInfo{})
	require.NoError(t, err)
	require.NotNil(t, cert)
	require.Empty(t, cert.Certificate, "an empty certificate: none is offered")

	// A scanner that does not ask for one is reached as before.
	sc := serving(t)
	v := &Vulnscan{portalProxy: newProxy(), clientCert: cb}
	p := v.portalProxy.(*stubProxy)
	p.endpoints = append(p.endpoints, scannerRecord("a", sc.Server))
	a := browse(t, stratos(t, v), http.MethodPost, "/v1/summary", `{}`)
	require.Equal(t, http.StatusOK, a.status)

	// The plugin takes its certificate from the environment.
	plugin, err := Init(newProxy())
	require.NoError(t, err)
	require.NotNil(t, plugin.(*Vulnscan).clientCert)
}
