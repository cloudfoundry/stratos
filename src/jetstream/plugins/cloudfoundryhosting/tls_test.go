package cloudfoundryhosting

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestDiscoverySkipSSLValidationDefaultsToTrue(t *testing.T) {
	if !discoverySkipSSLValidation(env.NewVarSet()) {
		t.Error("unset must keep skipping verification")
	}
}

func TestDiscoverySkipSSLValidationCanBeTurnedOff(t *testing.T) {
	v := env.NewVarSet(env.WithMapLookup(map[string]string{CFApiSkipSSLValidation: "false"}))
	if discoverySkipSSLValidation(v) {
		t.Error("CF_API_SKIP_SSL_VALIDATION=false must enable verification")
	}
}
