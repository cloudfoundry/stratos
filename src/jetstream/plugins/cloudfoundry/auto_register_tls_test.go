package cloudfoundry

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func autoRegVars(m map[string]string) *env.VarSet { return env.NewVarSet(env.WithMapLookup(m)) }

func TestAutoRegisterSkipSSLValidationDefaultsToVerifying(t *testing.T) {
	if autoRegisterSkipSSLValidation(env.NewVarSet(), api.PortalConfig{}) {
		t.Error("unset must verify the certificate")
	}
}

func TestAutoRegisterSkipSSLValidationFollowsSkipSSLValidation(t *testing.T) {
	v := autoRegVars(map[string]string{"SKIP_SSL_VALIDATION": "true"})
	if !autoRegisterSkipSSLValidation(v, api.PortalConfig{}) {
		t.Error("SKIP_SSL_VALIDATION=true must skip verification")
	}
}

func TestAutoRegisterSkipSSLValidationWithCAVerifies(t *testing.T) {
	v := autoRegVars(map[string]string{"SKIP_SSL_VALIDATION": "true"})
	if autoRegisterSkipSSLValidation(v, api.PortalConfig{AutoRegisterCFCACert: "PEM"}) {
		t.Error("a configured CA must turn verification on")
	}
	if autoRegisterSkipSSLValidation(v, api.PortalConfig{AutoRegisterCFCACertPath: "/x"}) {
		t.Error("a configured CA path must turn verification on")
	}
}

func TestAutoRegisterSkipSSLValidationOwnSettingWins(t *testing.T) {
	on := autoRegVars(map[string]string{autoRegSkipSSLValidationEnv: "true"})
	if !autoRegisterSkipSSLValidation(on, api.PortalConfig{}) {
		t.Error("AUTO_REG_CF_SKIP_SSL_VALIDATION=true must skip verification")
	}
	off := autoRegVars(map[string]string{autoRegSkipSSLValidationEnv: "false", "SKIP_SSL_VALIDATION": "true"})
	if autoRegisterSkipSSLValidation(off, api.PortalConfig{}) {
		t.Error("AUTO_REG_CF_SKIP_SSL_VALIDATION=false must win")
	}
}
