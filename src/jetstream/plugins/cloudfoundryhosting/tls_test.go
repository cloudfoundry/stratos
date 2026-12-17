package cloudfoundryhosting

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func vars(m map[string]string) *env.VarSet { return env.NewVarSet(env.WithMapLookup(m)) }

func TestDiscoverySkipSSLValidationDefaultsToVerifying(t *testing.T) {
	if discoverySkipSSLValidation(env.NewVarSet()) {
		t.Error("unset must verify the certificate")
	}
}

func TestDiscoverySkipSSLValidationFollowsSkipSSLValidation(t *testing.T) {
	if !discoverySkipSSLValidation(vars(map[string]string{"SKIP_SSL_VALIDATION": "true"})) {
		t.Error("SKIP_SSL_VALIDATION=true must skip verification")
	}
}

func TestDiscoverySkipSSLValidationOwnSettingWins(t *testing.T) {
	if !discoverySkipSSLValidation(vars(map[string]string{CFApiSkipSSLValidation: "true"})) {
		t.Error("CF_API_SKIP_SSL_VALIDATION=true must skip verification")
	}
	if discoverySkipSSLValidation(vars(map[string]string{CFApiSkipSSLValidation: "false", "SKIP_SSL_VALIDATION": "true"})) {
		t.Error("CF_API_SKIP_SSL_VALIDATION=false must win over SKIP_SSL_VALIDATION")
	}
}

func TestDiscoveryCACert(t *testing.T) {
	if got := discoveryCACert(&api.PortalConfig{AutoRegisterCFCACert: "INLINE"}); got != "INLINE" {
		t.Errorf("inline CA = %q", got)
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(path, []byte("FROMFILE"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := discoveryCACert(&api.PortalConfig{AutoRegisterCFCACert: "INLINE", AutoRegisterCFCACertPath: path}); got != "FROMFILE" {
		t.Errorf("path must win, got %q", got)
	}
	if got := discoveryCACert(&api.PortalConfig{AutoRegisterCFCACertPath: path + ".missing"}); got != "" {
		t.Errorf("unreadable path = %q, want empty", got)
	}
}
