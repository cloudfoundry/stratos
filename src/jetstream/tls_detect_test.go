package main

import (
	"crypto/tls"
	"os"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

func TestDetectTLSCertConfiguredWinsOverDevCerts(t *testing.T) {
	dir := t.TempDir()
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	os.Chdir(dir)
	os.MkdirAll("dev-certs", 0o755)
	os.WriteFile("dev-certs/pproxy.crt", []byte("x"), 0o600)
	os.WriteFile("dev-certs/pproxy.key", []byte("x"), 0o600)
	os.WriteFile("mine.crt", []byte("c"), 0o600)
	os.WriteFile("mine.key", []byte("k"), 0o600)

	c, k, err := detectTLSCert(api.PortalConfig{TLSCertPath: "mine.crt", TLSCertKeyPath: "mine.key"})
	if err != nil || c != "mine.crt" || k != "mine.key" {
		t.Fatalf("configured cert must win, got %s %s %v", c, k, err)
	}
	c, _, err = detectTLSCert(api.PortalConfig{TLSCert: "c", TLSCertKey: "k"})
	if err != nil || c != "pproxy.crt" {
		t.Fatalf("inline cert must win over dev-certs, got %s %v", c, err)
	}
	c, _, _ = detectTLSCert(api.PortalConfig{})
	if c != "dev-certs/pproxy.crt" {
		t.Fatalf("dev-certs used when nothing configured, got %s", c)
	}
}

func TestDetectTLSCertGeneratesWhenNothingConfigured(t *testing.T) {
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	os.Chdir(t.TempDir())
	c, k, err := detectTLSCert(api.PortalConfig{})
	if err != nil {
		t.Fatal(err)
	}
	cb, kb, err := tlsKeyPair(c, k)
	if err == nil {
		_, err = tls.X509KeyPair(cb, kb)
	}
	if err != nil {
		t.Fatalf("generated pair must load: %v", err)
	}
}
