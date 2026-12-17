package main

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
)

func TestSessionAndHashSettingsDefaultAndOverride(t *testing.T) {
	t.Cleanup(func() { crypto.SetMaxConcurrentHashes(0) })

	pc, err := loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET": "x",
	})))
	require.NoError(t, err)
	require.Equal(t, 0, pc.LocalSessionMaxAgeInSecs, "local sessions are not limited by default")
	require.Equal(t, 0, pc.PasswordHashConcurrency, "unset means the crypto package default")

	pc, err = loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET":      "x",
		"LOCAL_SESSION_MAX_AGE":     "3600",
		"PASSWORD_HASH_CONCURRENCY": "2",
	})))
	require.NoError(t, err)
	require.Equal(t, 3600, pc.LocalSessionMaxAgeInSecs)
	require.Equal(t, 2, pc.PasswordHashConcurrency)
}
