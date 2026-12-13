package cloudfoundry

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestAutoRegisterSkipSSLValidationDefaultsToTrue(t *testing.T) {
	if !autoRegisterSkipSSLValidation(env.NewVarSet()) {
		t.Error("unset must keep skipping verification")
	}
}

func TestAutoRegisterSkipSSLValidationCanBeTurnedOff(t *testing.T) {
	v := env.NewVarSet(env.WithMapLookup(map[string]string{"AUTO_REG_CF_SKIP_SSL_VALIDATION": "false"}))
	if autoRegisterSkipSSLValidation(v) {
		t.Error("AUTO_REG_CF_SKIP_SSL_VALIDATION=false must enable verification")
	}
}
