package tokens

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/stretchr/testify/require"
)

const oidcMetadata = `{"ClientID":"kube","ClientSecret":"s3cret-value","IssuerURL":"https://idp.example.com"}`

func metadataTestRepo(t *testing.T) (*sql.DB, api.TokenRepository) {
	t.Helper()
	db, err := datastore.GetInMemorySQLLiteConnection()
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	InitRepositoryProvider(datastore.SQLITE)
	repo, err := NewPgsqlTokenRepository(db)
	require.NoError(t, err)
	return db, repo
}

func storedMetadata(t *testing.T, db *sql.DB) string {
	t.Helper()
	var stored string
	require.NoError(t, db.QueryRow("SELECT meta_data FROM tokens WHERE cnsi_guid = 'kube'").Scan(&stored))
	return stored
}

func requireMetadataEverywhere(t *testing.T, repo api.TokenRepository, want string) {
	t.Helper()
	tr, err := repo.FindCNSIToken("kube", "user", mockEncryptionKey)
	require.NoError(t, err)
	require.Equal(t, want, tr.Metadata)
	all, err := repo.FindAllCNSITokenBackup("kube", mockEncryptionKey)
	require.NoError(t, err)
	require.Len(t, all, 1)
	require.Equal(t, want, all[0].TokenRecord.Metadata, "a backup holds the readable value, for a restore with another key")
}

// The metadata of an OIDC login holds the client secret, so it is encrypted
// like the tokens beside it: when it is first saved and on each refresh.
func TestOIDCMetadataIsStoredEncrypted(t *testing.T) {
	db, repo := metadataTestRepo(t)
	tr := api.TokenRecord{AuthToken: "a", RefreshToken: "r", AuthType: api.AuthTypeOIDC, Metadata: oidcMetadata}
	for _, step := range []string{"insert", "update"} {
		require.NoError(t, repo.SaveCNSIToken("kube", "user", tr, mockEncryptionKey), step)
		stored := storedMetadata(t, db)
		require.NotContains(t, stored, "s3cret-value", step)
		require.NotContains(t, stored, "ClientSecret", step)
		requireMetadataEverywhere(t, repo, oidcMetadata)
	}
}

// A value from an earlier version is plain text. It still works, and reading
// it replaces it with the encrypted form.
func TestPlainOIDCMetadataIsEncryptedWhenRead(t *testing.T) {
	db, repo := metadataTestRepo(t)
	tr := api.TokenRecord{AuthToken: "a", RefreshToken: "r", AuthType: api.AuthTypeOIDC, Metadata: oidcMetadata}
	require.NoError(t, repo.SaveCNSIToken("kube", "user", tr, mockEncryptionKey))
	_, err := db.Exec("UPDATE tokens SET meta_data = ?", oidcMetadata)
	require.NoError(t, err)

	requireMetadataEverywhere(t, repo, oidcMetadata)
	require.NotContains(t, storedMetadata(t, db), "s3cret-value")
	requireMetadataEverywhere(t, repo, oidcMetadata)
}

// With the wrong key the login is refused rather than used with a broken
// client secret, as for the tokens.
func TestOIDCMetadataThatCannotBeRead(t *testing.T) {
	db, repo := metadataTestRepo(t)
	tr := api.TokenRecord{AuthToken: "a", RefreshToken: "r", AuthType: api.AuthTypeOIDC, Metadata: oidcMetadata}
	require.NoError(t, repo.SaveCNSIToken("kube", "user", tr, mockEncryptionKey))
	_, err := db.Exec("UPDATE tokens SET meta_data = ?", strings.SplitN(storedMetadata(t, db), ":", 2)[0]+":not base64")
	require.NoError(t, err)
	_, err = repo.FindCNSIToken("kube", "user", mockEncryptionKey)
	require.Error(t, err)
}

// Other metadata holds no secret and stays as it is.
func TestOtherMetadataStaysReadable(t *testing.T) {
	db, repo := metadataTestRepo(t)
	const metrics = `[{"type":"cf","url":"https://doppler.example.com"}]`
	tr := api.TokenRecord{AuthToken: "a", RefreshToken: "r", AuthType: "HttpBasic", Metadata: metrics}
	require.NoError(t, repo.SaveCNSIToken("kube", "user", tr, mockEncryptionKey))
	require.Equal(t, metrics, storedMetadata(t, db))
	requireMetadataEverywhere(t, repo, metrics)
}
