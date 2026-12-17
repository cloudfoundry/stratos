package terminal

import (
	"testing"

	"k8s.io/client-go/rest"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

func TestShellQuote(t *testing.T) {
	cases := map[string]string{
		"plain":        "'plain'",
		"a;b $(x) `y`": "'a;b $(x) `y`'",
		"it's":         `'it'\''s'`,
	}
	for in, want := range cases {
		if got := shellQuote(in); got != want {
			t.Errorf("shellQuote(%q) = %s, want %s", in, got, want)
		}
	}
}

func TestCheckSharedTokenAllowed(t *testing.T) {
	shared := api.TokenRecord{SystemShared: true}
	if checkSharedTokenAllowed(shared, func() bool { return false }) == nil {
		t.Fatal("non-admin must be refused a shared token")
	}
	if checkSharedTokenAllowed(shared, func() bool { return true }) != nil {
		t.Fatal("admin may use a shared token")
	}
	if checkSharedTokenAllowed(api.TokenRecord{}, func() bool { t.Fatal("not consulted"); return false }) != nil {
		t.Fatal("personal token always allowed")
	}
}

func TestApplyInClusterTLS(t *testing.T) {
	cfg := &rest.Config{TLSClientConfig: rest.TLSClientConfig{Insecure: true}}
	applyInClusterTLS(cfg, []byte("PEM"))
	if cfg.Insecure || string(cfg.CAData) != "PEM" {
		t.Errorf("with a CA: insecure %v, CA %q; want verified against the CA", cfg.Insecure, cfg.CAData)
	}
	cfg = &rest.Config{}
	applyInClusterTLS(cfg, nil)
	if !cfg.Insecure {
		t.Error("without a CA the dev fallback skips verification, as the exec connection does")
	}
}
