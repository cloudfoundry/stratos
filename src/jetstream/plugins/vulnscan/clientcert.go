package vulnscan

import (
	"crypto/tls"
	"errors"
	"fmt"
	"os"
	"sync"
)

// clientCertificate gives the certificate Stratos presents to a scanner
// that asks for one: the Diego instance identity (CF_INSTANCE_CERT and
// CF_INSTANCE_KEY) when Stratos runs as a CF app, else the pair named by
// VULNSCAN_CLIENT_CERT_FILE and VULNSCAN_CLIENT_KEY_FILE. The files are
// read on the first handshake and again whenever either file's
// modification time or size changes, so a rotated pair is picked up
// without a restart. With nothing configured the certificate is empty,
// and none is offered. A configured pair that cannot be read fails the
// handshake with the reason; it is read again on the next one.
func clientCertificate(env func(string) string) func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
	certFile, keyFile := env("CF_INSTANCE_CERT"), env("CF_INSTANCE_KEY")
	if certFile == "" || keyFile == "" {
		certFile, keyFile = env("VULNSCAN_CLIENT_CERT_FILE"), env("VULNSCAN_CLIENT_KEY_FILE")
	}
	if certFile == "" && keyFile == "" {
		return func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return &tls.Certificate{}, nil
		}
	}

	var (
		mu     sync.Mutex
		cached *tls.Certificate
		seen   [2]fileStamp
	)
	return func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
		if certFile == "" || keyFile == "" {
			return nil, errors.New("the scanner client certificate needs both VULNSCAN_CLIENT_CERT_FILE and VULNSCAN_CLIENT_KEY_FILE")
		}
		now, err := stamps(certFile, keyFile)
		if err != nil {
			return nil, fmt.Errorf("reading the scanner client certificate: %w", err)
		}
		mu.Lock()
		defer mu.Unlock()
		if cached != nil && now == seen {
			return cached, nil
		}
		cert, err := tls.LoadX509KeyPair(certFile, keyFile)
		if err != nil {
			return nil, fmt.Errorf("reading the scanner client certificate: %w", err)
		}
		cached, seen = &cert, now
		return cached, nil
	}
}

// fileStamp tells whether a file changed.
type fileStamp struct {
	mod  int64 // nanoseconds since the epoch
	size int64
}

func stamps(certFile, keyFile string) ([2]fileStamp, error) {
	var out [2]fileStamp
	for i, name := range []string{certFile, keyFile} {
		fi, err := os.Stat(name)
		if err != nil {
			return out, err
		}
		out[i] = fileStamp{mod: fi.ModTime().UnixNano(), size: fi.Size()}
	}
	return out, nil
}
