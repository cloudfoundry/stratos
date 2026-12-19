package terminal

import (
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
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

func TestTerminalsBelongToTheirRelease(t *testing.T) {
	one := &KubeTerminal{Release: "one"}
	meta := metav1.ObjectMeta{}
	one.setResourceMetadata(&meta, "session", "user")

	for _, c := range []struct {
		release string
		want    bool
	}{{"one", true}, {"two", false}, {"", true}} {
		selector, err := labels.Parse((&KubeTerminal{Release: c.release}).selector())
		if err != nil {
			t.Fatal(err)
		}
		if got := selector.Matches(labels.Set(meta.Labels)); got != c.want {
			t.Errorf("a console of release %q finds the terminal: %v, want %v", c.release, got, c.want)
		}
	}
}
