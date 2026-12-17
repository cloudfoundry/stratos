package main

import (
	"net/url"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/console_config"
	"github.com/stretchr/testify/require"
)

var testSecretKey = []byte("0123456789abcdef0123456789abcdef")

func TestSealSecretRoundTrip(t *testing.T) {
	sealed, err := sealSecret(testSecretKey, "s3cret-value")
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(sealed, sealedSecretPrefix))
	require.NotContains(t, sealed, "s3cret-value")

	plain, legacy, err := openSecret(testSecretKey, sealed)
	require.NoError(t, err)
	require.False(t, legacy)
	require.Equal(t, "s3cret-value", plain)

	// A different key cannot read it as the original text.
	other := []byte("fedcba9876543210fedcba9876543210")
	got, _, err := openSecret(other, sealed)
	if err == nil {
		require.NotEqual(t, "s3cret-value", got)
	}

	plain, legacy, err = openSecret(testSecretKey, "old-plain")
	require.NoError(t, err)
	require.True(t, legacy)
	require.Equal(t, "old-plain", plain)
}

func secretTestProxy(t *testing.T) (*portalProxy, console_config.Repository) {
	db, err := datastore.GetInMemorySQLLiteConnection()
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	repo, err := console_config.NewPostgresConsoleConfigRepository(db)
	require.NoError(t, err)
	pp := &portalProxy{DatabaseConnectionPool: db}
	pp.Config.EncryptionKeyInBytes = testSecretKey
	return pp, repo
}

// The setup page stores the console client secret encrypted.
func TestSetupStoresTheClientSecretEncrypted(t *testing.T) {
	pp, repo := secretTestProxy(t)
	u, _ := url.Parse("https://uaa.example.com")
	cfg := &api.ConsoleConfig{UAAEndpoint: u, AuthorizationEndpoint: u, ConsoleClient: "c", ConsoleClientSecret: "s3cret-value"}
	require.NoError(t, pp.sealSetupSecrets(cfg))
	require.NoError(t, saveConsoleConfig(repo, cfg))

	stored, ok, err := repo.GetValue("env", "CONSOLE_CLIENT_SECRET")
	require.NoError(t, err)
	require.True(t, ok)
	require.NotContains(t, stored, "s3cret-value")
	require.True(t, strings.HasPrefix(stored, sealedSecretPrefix))
}

// A secret stored as plain text by an earlier version is read as it is and
// saved again encrypted; the next load reads the encrypted value.
func TestLegacyPlaintextClientSecretIsReadAndResaved(t *testing.T) {
	pp, repo := secretTestProxy(t)
	require.NoError(t, repo.SetValue("env", "CONSOLE_CLIENT_SECRET", "legacy-plain"))
	require.NoError(t, console_config.InitializeConfEnvProvider(repo))

	require.Equal(t, "legacy-plain", pp.openConsoleClientSecret("legacy-plain"))

	stored, _, err := repo.GetValue("env", "CONSOLE_CLIENT_SECRET")
	require.NoError(t, err)
	require.NotContains(t, stored, "legacy-plain")
	require.True(t, strings.HasPrefix(stored, sealedSecretPrefix))

	require.NoError(t, console_config.InitializeConfEnvProvider(repo))
	require.Equal(t, "legacy-plain", pp.openConsoleClientSecret(stored))
}

// A value that did not come from the settings table (an environment
// variable) is not written to it.
func TestEnvClientSecretIsNotSaved(t *testing.T) {
	pp, repo := secretTestProxy(t)
	require.NoError(t, console_config.InitializeConfEnvProvider(repo))
	require.Equal(t, "from-env", pp.openConsoleClientSecret("from-env"))
	_, ok, err := repo.GetValue("env", "CONSOLE_CLIENT_SECRET")
	require.NoError(t, err)
	require.False(t, ok)
}

// With a different ENCRYPTION_KEY the stored secret is unreadable: it is not
// used.
func TestClientSecretUnreadableWithAnotherKey(t *testing.T) {
	pp, _ := secretTestProxy(t)
	sealed, err := sealSecret([]byte("fedcba9876543210fedcba9876543210"), "s3cret-value")
	require.NoError(t, err)
	require.NotEqual(t, "s3cret-value", pp.openConsoleClientSecret(sealed))
}
